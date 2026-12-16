import express from "express";
import helmet from "helmet";
import bcrypt from "bcryptjs";
import { pool, initDb } from "./db.js";
import { createToken, requireAuth } from "./security.js";
import { toLoginUserDto, toUserModel } from "./user.js";
import { catalogRouter } from "./catalog.js";
import { storageRouter } from "./storage.js";

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb" }));

app.get("/", (_req, res) => res.json({
  service: "GrowLauncher Private API",
  status: "ok",
  mode: "independent-coursework-backend"
}));

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", database: "connected" });
  } catch {
    res.status(503).json({ status: "error", database: "unavailable" });
  }
});

// Keep public configuration and Discord ID readable during maintenance.
app.use("/api", async (req, res, next) => {
  if (req.path === "/discord-id" || req.path === "/configuration") return next();
  try {
    const result = await pool.query("SELECT value FROM app_settings WHERE key = 'maintenance_enabled'");
    if (result.rows[0]?.value === "true") {
      const msg = await pool.query("SELECT value FROM app_settings WHERE key = 'maintenance_message'");
      return res.status(503).json({
        success: false,
        message: msg.rows[0]?.value || "GrowLauncher sedang maintenance. Silakan coba lagi nanti."
      });
    }
    return next();
  } catch (error) {
    console.error("maintenance check error:", error.message);
    return res.status(503).json({ success: false, message: "Status server tidak dapat diperiksa." });
  }
});

// LoginResponse.user is UserDto (discord_id is a 32-bit local app user ID).
app.post("/api/login", async (req, res) => {
  const discordId = String(req.body?.discord_id ?? "").trim();
  const password = String(req.body?.password ?? "");
  if (!discordId || !password) {
    return res.status(400).json({ success: false, message: "Discord ID dan password wajib diisi", token: "", user: null });
  }
  try {
    const result = await pool.query(
      `SELECT id, discord_id, username, display_name, role, password_hash
       FROM app_users WHERE discord_id = $1 LIMIT 1`, [discordId]
    );
    const row = result.rows[0];
    const valid = row ? await bcrypt.compare(password, row.password_hash) : false;
    if (!valid) return res.status(401).json({ success: false, message: "Discord ID atau password salah", token: "", user: null });
    const token = createToken(row);
    return res.json({ success: true, message: "Login berhasil", token, user: toLoginUserDto(row) });
  } catch (error) {
    console.error("login error:", error.message);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan server", token: "", user: null });
  }
});

// Authenticated launcher heartbeat. A user is counted online for 90 seconds after the last heartbeat.
app.post("/api/presence", requireAuth, async (req, res) => {
  try {
    await pool.query("UPDATE app_users SET last_seen_at = NOW() WHERE id = $1", [req.auth.sub]);
    const result = await pool.query("SELECT COUNT(*)::int AS online FROM app_users WHERE last_seen_at > NOW() - INTERVAL '90 seconds'");
    return res.json({ success: true, online: result.rows[0].online });
  } catch (error) {
    console.error("presence heartbeat:", error.message);
    return res.status(500).json({ success: false, message: "Gagal memperbarui status online" });
  }
});

app.get("/api/discord-id", (_req, res) => {
  const configured = String(process.env.PUBLIC_DISCORD_ID || process.env.DISCORD_CLIENT_ID || "0").trim();
  const discordId = /^\d+$/.test(configured) ? configured : "0";
  res.type("application/json").send('{"success":true,"discord_id":' + discordId + '}');
});

app.get("/api/configuration", (_req, res) => {
  res.json({
    success: true,
    message: {
      information_message: process.env.GL_INFORMATION_MESSAGE || "",
      information_title: process.env.GL_INFORMATION_TITLE || "",
      latest_client_version: process.env.GL_LATEST_CLIENT_VERSION || "",
      latest_supported_growtopia_version: process.env.GL_LATEST_GROWTOPIA_VERSION || process.env.GL_LATEST_GROWBUILDO_VERSION || "",
      latest_supported_growbuildo_version: process.env.GL_LATEST_GROWBUILDO_VERSION || "",
      minimum_client_version: Number.parseInt(process.env.GL_MINIMUM_CLIENT_VERSION || "0", 10) || 0,
      notification_message: process.env.GL_NOTIFICATION_MESSAGE || "",
      notification_title: process.env.GL_NOTIFICATION_TITLE || "",
      notification_version: Number.parseInt(process.env.GL_NOTIFICATION_VERSION || "0", 10) || 0,
      warning_message: process.env.GL_WARNING_MESSAGE || "",
      warning_show: Number.parseInt(process.env.GL_WARNING_SHOW || "0", 10) || 0,
      warning_title: process.env.GL_WARNING_TITLE || ""
    }
  });
});

app.use("/api", storageRouter);
app.use("/api", catalogRouter);

app.get("/api/user", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, discord_id, username, display_name, role, bio, motto, profile_url
       FROM app_users WHERE id = $1 LIMIT 1`, [req.auth.sub]
    );
    const row = result.rows[0];
    if (!row) return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan", user: null });
    return res.json({ status: true, message: "OK", user: toUserModel(row) });
  } catch (error) {
    console.error("user lookup error:", error.message);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan server", user: null });
  }
});

app.patch("/api/user/profile", requireAuth, async (req, res) => {
  const allowed = ["bio", "motto", "name"];
  const updates = Object.fromEntries(allowed.filter(k => typeof req.body?.[k] === "string")
    .map(k => [k, req.body[k].trim().slice(0, 500)]));
  if (!Object.keys(updates).length) return res.status(400).json({ success: false, message: "Tidak ada field profil valid" });
  const columns = { bio: "bio", motto: "motto", name: "display_name" };
  const values = [], sets = [];
  for (const [key, value] of Object.entries(updates)) { values.push(value); sets.push(`${columns[key]}=$${values.length}`); }
  values.push(req.auth.sub);
  try {
    await pool.query(`UPDATE app_users SET ${sets.join(", ")}, updated_at=NOW() WHERE id=$${values.length}`, values);
    res.json({ success: true, message: "Profil diperbarui" });
  } catch (e) {
    console.error("profile update:", e.message);
    res.status(500).json({ success: false, message: "Gagal memperbarui profil" });
  }
});

app.use("/api", (_req, res) => res.status(501).json({
  success: false,
  message: "Endpoint ini belum diimplementasikan pada backend independen."
}));

const port = Number(process.env.PORT || 3000);
await initDb();
app.listen(port, "0.0.0.0", () => console.log(`GrowLauncher API listening on ${port}`));
