import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ActivityType } from "discord.js";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool, initDb } from "./db.js";

const { DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !DISCORD_CLIENT_ID) {
  throw new Error("DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID are required");
}

const adminIds = new Set(
  String(process.env.ADMIN_DISCORD_IDS || "").split(",").map(x => x.trim()).filter(Boolean)
);
const isAdmin = interaction =>
  adminIds.has(interaction.user.id) ||
  interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true;

const commands = [
  new SlashCommandBuilder().setName("register")
    .setDescription("Daftarkan akun GrowLauncher Private"),
  new SlashCommandBuilder().setName("discordid")
    .setDescription("Tampilkan Discord ID milikmu"),
  new SlashCommandBuilder().setName("cek-terdaftar")
    .setDescription("Cek status registrasi akun")
    .addUserOption(o => o.setName("pengguna").setDescription("Pengguna yang ingin diperiksa")),
  new SlashCommandBuilder().setName("akun-terdaftar")
    .setDescription("Lihat daftar akun yang sudah terdaftar (admin)"),
  new SlashCommandBuilder().setName("ganti-password")
    .setDescription("Buat password aplikasi baru untuk akunmu"),
  new SlashCommandBuilder().setName("setgrowid")
    .setDescription("Simpan atau perbarui GrowID milikmu")
    .addStringOption(o => o.setName("growid").setDescription("GrowID Growtopia").setRequired(true).setMaxLength(24)),
  new SlashCommandBuilder().setName("cek-growid")
    .setDescription("Periksa GrowID yang tersimpan")
    .addUserOption(o => o.setName("pengguna").setDescription("Pengguna yang ingin diperiksa")),
  new SlashCommandBuilder().setName("maintenance")
    .setDescription("Aktifkan atau nonaktifkan maintenance (admin)")
    .addBooleanOption(o => o.setName("aktif").setDescription("True untuk aktif, false untuk nonaktif").setRequired(true))
    .addStringOption(o => o.setName("pesan").setDescription("Pesan maintenance untuk pengguna").setMaxLength(300)),
  new SlashCommandBuilder().setName("status-maintenance")
    .setDescription("Lihat status maintenance")
].map(c => c.toJSON());

const rest = new REST({ version: "10" }).setToken(DISCORD_BOT_TOKEN);
const route = DISCORD_GUILD_ID
  ? Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID)
  : Routes.applicationCommands(DISCORD_CLIENT_ID);
await rest.put(route, { body: commands });

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
async function refreshOnlinePresence() {
  try {
    const r = await pool.query("SELECT COUNT(*)::int AS online FROM app_users WHERE last_seen_at > NOW() - INTERVAL '90 seconds'");
    const online = r.rows[0]?.online ?? 0;
    client.user.setPresence({
      activities: [{ name: `GrowPrivate Online: ${online}`, type: ActivityType.Watching }],
      status: "online"
    });
  } catch (error) {
    console.error("presence update error:", error.message);
  }
}
client.once("ready", async () => {
  console.log(`Discord bot ready: ${client.user.tag}`);
  await refreshOnlinePresence();
  setInterval(refreshOnlinePresence, 15000);
});

async function getSetting(key) {
  const r = await pool.query("SELECT value FROM app_settings WHERE key = $1", [key]);
  return r.rows[0]?.value ?? "";
}
async function setSetting(key, value) {
  await pool.query(
    "INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()",
    [key, value]
  );
}
async function denyUnlessAdmin(interaction) {
  if (isAdmin(interaction)) return false;
  await interaction.editReply("Command ini hanya dapat digunakan administrator.");
  return true;
}

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;
  await interaction.deferReply({ ephemeral: true });
  try {
    const discordId = interaction.user.id;
    const username = interaction.user.username;
    const displayName = interaction.user.globalName || username;
    const name = interaction.commandName;

    if (name === "discordid") {
      return interaction.editReply(`Discord ID kamu: \`${discordId}\``);
    }

    if (name === "register") {
      if ((await getSetting("maintenance_enabled")) === "true") {
        const msg = await getSetting("maintenance_message");
        return interaction.editReply(`Pendaftaran sedang ditutup karena maintenance.${msg ? `\\nPesan: ${msg}` : ""}`);
      }
      const existing = await pool.query("SELECT id FROM app_users WHERE discord_id = $1 LIMIT 1", [discordId]);
      if (existing.rowCount) return interaction.editReply("Akun Discord ini sudah terdaftar. Gunakan /ganti-password jika perlu membuat password baru.");
      const password = crypto.randomBytes(9).toString("base64url");
      const hash = await bcrypt.hash(password, 12);
      await pool.query(
        "INSERT INTO app_users (discord_id, username, display_name, role, password_hash) VALUES ($1, $2, $3, 'user', $4)",
        [discordId, username, displayName, hash]
      );
      return interaction.editReply(`Registrasi berhasil.\\nDiscord ID: \`${discordId}\`\\nPassword aplikasi: \`${password}\`\\nSimpan password ini sekarang; pesan ini hanya terlihat olehmu.`);
    }

    if (name === "cek-terdaftar") {
      const target = interaction.options.getUser("pengguna") || interaction.user;
      if (target.id !== discordId && !isAdmin(interaction)) {
        return interaction.editReply("Kamu hanya dapat memeriksa status akunmu sendiri.");
      }
      const r = await pool.query("SELECT username, display_name, created_at FROM app_users WHERE discord_id = $1 LIMIT 1", [target.id]);
      if (!r.rowCount) return interaction.editReply(`<@${target.id}> belum terdaftar.`);
      const u = r.rows[0];
      return interaction.editReply(`<@${target.id}> sudah terdaftar. Username: **${u.username}**\\nTanggal registrasi: <t:${Math.floor(new Date(u.created_at).getTime()/1000)}:F>`);
    }

    if (name === "akun-terdaftar") {
      if (await denyUnlessAdmin(interaction)) return;
      const r = await pool.query("SELECT discord_id, username, growid FROM app_users ORDER BY created_at DESC LIMIT 25");
      const total = await pool.query("SELECT COUNT(*)::int AS count FROM app_users");
      const lines = r.rows.map((u, i) => `${i+1}. <@${u.discord_id}> — ${u.username} — GrowID: ${u.growid || "belum diatur"}`);
      return interaction.editReply(`Total akun: **${total.rows[0].count}**\\n${lines.join("\\n") || "Belum ada akun."}${Number(total.rows[0].count) > r.rowCount ? "\\nMenampilkan 25 akun terbaru." : ""}`);
    }

    if (name === "ganti-password") {
      const r = await pool.query("SELECT id FROM app_users WHERE discord_id = $1 LIMIT 1", [discordId]);
      if (!r.rowCount) return interaction.editReply("Akunmu belum terdaftar. Gunakan /register terlebih dahulu.");
      const password = crypto.randomBytes(9).toString("base64url");
      const hash = await bcrypt.hash(password, 12);
      await pool.query("UPDATE app_users SET password_hash = $1, updated_at = NOW() WHERE discord_id = $2", [hash, discordId]);
      return interaction.editReply(`Password aplikasi berhasil diganti: \`${password}\`\\nSimpan password baru ini. Password lama sudah tidak berlaku.`);
    }

    if (name === "setgrowid") {
      const growid = interaction.options.getString("growid", true).trim();
      if (!/^[A-Za-z0-9_]{2,24}$/.test(growid)) {
        return interaction.editReply("GrowID harus 2–24 karakter dan hanya boleh berisi huruf, angka, atau underscore.");
      }
      const r = await pool.query("UPDATE app_users SET growid = $1, updated_at = NOW() WHERE discord_id = $2 RETURNING id", [growid, discordId]);
      if (!r.rowCount) return interaction.editReply("Akunmu belum terdaftar. Gunakan /register terlebih dahulu.");
      return interaction.editReply(`GrowID berhasil disimpan: **${growid}**`);
    }

    if (name === "cek-growid") {
      const target = interaction.options.getUser("pengguna") || interaction.user;
      if (target.id !== discordId && !isAdmin(interaction)) {
        return interaction.editReply("Kamu hanya dapat memeriksa GrowID milikmu sendiri.");
      }
      const r = await pool.query("SELECT growid FROM app_users WHERE discord_id = $1 LIMIT 1", [target.id]);
      if (!r.rowCount) return interaction.editReply("Akun belum terdaftar.");
      return interaction.editReply(r.rows[0].growid ? `GrowID <@${target.id}>: **${r.rows[0].growid}**` : "GrowID belum diatur. Gunakan /setgrowid.");
    }

    if (name === "maintenance") {
      if (await denyUnlessAdmin(interaction)) return;
      const enabled = interaction.options.getBoolean("aktif", true);
      const message = interaction.options.getString("pesan")?.trim() || "";
      await setSetting("maintenance_enabled", String(enabled));
      await setSetting("maintenance_message", message);
      return interaction.editReply(enabled
        ? `Maintenance **AKTIF**. ${message || "Akses API launcher dibatasi sampai maintenance dinonaktifkan."}`
        : "Maintenance **NONAKTIF**. Akses API launcher dibuka kembali.");
    }

    if (name === "status-maintenance") {
      const enabled = (await getSetting("maintenance_enabled")) === "true";
      const message = await getSetting("maintenance_message");
      return interaction.editReply(`Status maintenance: **${enabled ? "AKTIF" : "NONAKTIF"}**${message ? `\\nPesan: ${message}` : ""}`);
    }
  } catch (error) {
    console.error(`Discord command ${interaction.commandName} error:`, error.message);
    return interaction.editReply("Command gagal karena server bermasalah. Coba lagi nanti.");
  }
});

await initDb();
await client.login(DISCORD_BOT_TOKEN);
