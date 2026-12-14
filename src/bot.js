import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder } from "discord.js";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool, initDb } from "./db.js";

const { DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !DISCORD_CLIENT_ID) {
  throw new Error("DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID are required");
}

const command = new SlashCommandBuilder()
  .setName("register")
  .setDescription("Buat akun GrowLauncher Private untuk server pengujian");

const rest = new REST({ version: "10" }).setToken(DISCORD_BOT_TOKEN);
const route = DISCORD_GUILD_ID
  ? Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID)
  : Routes.applicationCommands(DISCORD_CLIENT_ID);

await rest.put(route, { body: [command.toJSON()] });

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once("ready", () => console.log(`Discord bot ready: ${client.user.tag}`));

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "register") return;

  await interaction.deferReply({ ephemeral: true });
  try {
    const discordId = interaction.user.id;
    const username = interaction.user.username;
    const displayName = interaction.user.globalName || username;

    const existing = await pool.query(
      "SELECT id FROM app_users WHERE discord_id = $1 LIMIT 1",
      [discordId]
    );
    if (existing.rowCount) {
      return interaction.editReply(
        "Akun Discord ini sudah terdaftar. Hubungi administrator server pengujian jika perlu reset password."
      );
    }

    const password = crypto.randomBytes(9).toString("base64url");
    const passwordHash = await bcrypt.hash(password, 12);
    await pool.query(
      `INSERT INTO app_users (discord_id, username, display_name, role, password_hash)
       VALUES ($1, $2, $3, 'user', $4)`,
      [discordId, username, displayName, passwordHash]
    );

    return interaction.editReply(
      `Akun GrowLauncher Private berhasil dibuat.\\nDiscord ID: \`${discordId}\`\\nPassword aplikasi: \`${password}\`\\n\\nSimpan password ini sekarang. Jangan bagikan kepada siapa pun.`
    );
  } catch (error) {
    console.error("register error:", error.message);
    return interaction.editReply("Pendaftaran gagal karena server bermasalah. Coba lagi nanti.");
  }
});

await initDb();
await client.login(DISCORD_BOT_TOKEN);
