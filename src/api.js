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

// LoginResponse.user is UserDto (discord_id is a 32-bit local app user ID).
app.post("/api/login", async (req, res) => {
  const discordId = String(req.body?.discord_id ?? "").trim();
  const password = String(req.body?.password ?? "");
  if (!discordId || !password) {
    return res.status(400).json({
      success: false, message: "Discord ID dan password wajib diisi", token: "", user: null
    });
  }

  try {
    const result = await pool.query(
      `SELECT id, discord_id, username, display_name, role, password_hash
       FROM app_users WHERE discord_id = $1 LIMIT 1`,
      [discordId]
    );
    const row = result.rows[0];
    const valid = row ? await bcrypt.compare(password, row.password_hash) : false;

    if (!valid) {
      return res.status(401).json({
        success: false, message: "Discord ID atau password salah", token: "", user: null
      });
    }

    const token = createToken(row);
    return res.json({
      success: true,
      message: "Login berhasil",
      token,
      user: toLoginUserDto(row)
    });
  } catch (error) {
    console.error("login error:", error.message);
    return res.status(500).json({
      success: false, message: "Terjadi kesalahan server", token: "", user: null
    });
  }
});

// DiscordIdResponse requires both success and discord_id (Long).
// Return the snowflake as a decimal string so JavaScript cannot round it.
app.get("/api/discord-id", (_req, res) => {
  const configured = String(process.env.PUBLIC_DISCORD_ID || process.env.DISCORD_CLIENT_ID || "0").trim();
  const discordId = /^\d+$/.test(configured) ? configured : "0";
  res.type("application/json").send('{"success":true,"discord_id":' + discordId + '}');
});

// ResponseConfiguration maps its configuration property to the JSON key "message".
app.get("/api/configuration", (_req, res) => {
  res.json({
    success: true,
    message: {
    information_message: process.env.GL_INFORMATION_MESSAGE || "",
    information_title: process.env.GL_INFORMATION_TITLE || "",
    latest_client_version: process.env.GL_LATEST_CLIENT_VERSION || "",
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

// Catalog routes are registered before legacy placeholders so real database results win.\napp.use("/api", catalogRouter);\n\n// The regular creator endpoint is CreatorListResponse; popular is List<Creator>.
app.get("/api/creators", (req, res) => {
  const requestedPage = Number.parseInt(String(req.query.page || "1"), 10);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  res.json({ current_page: page, data: [], last_page: 1, total: 0 });
});
app.get("/api/creators/popular", (_req, res) => res.json([]));

// Script list endpoint returns ScriptListResponse. The database currently has
// no script catalog, so return a valid empty page instead of fabricated records.
app.get("/api/scripts", (req, res) => {
  const requestedPage = Number.parseInt(String(req.query.page || "1"), 10);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  res.json({ current_page: page, data: [], last_page: 1, total: 0 });
});
app.get("/api/scripts/popular", (_req, res) => res.json([]));

// The DEX declares GET /api/user as ResponseUser whose user is the full User model.
app.get("/api/user", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, discord_id, username, display_name, role, bio, motto, profile_url
       FROM app_users WHERE id = $1 LIMIT 1`,
      [req.auth.sub]
    );
    const row = result.rows[0];
    if (!row) return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan", user: null });
    return res.json({ status: true, message: "OK", user: toUserModel(row) });
  } catch (error) {
    console.error("user lookup error:", error.message);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan server", user: null });
  }
});

// The app sends a string map, but the exact accepted profile keys and upload
// storage contract are not yet confirmed. Do not silently invent write behavior.
app.all("/api/user/profile", (_req, res) => res.status(501).json({
  success: false,
  message: "Endpoint profil belum diimplementasikan: kontrak penyimpanan belum tersedia."
}));

app.use("/api", (_req, res) => res.status(501).json({
  success: false,
  message: "Endpoint ini belum diimplementasikan pada backend independen."
}));

const port = Number(process.env.PORT || 3000);
await initDb();
app.listen(port, "0.0.0.0", () => console.log(`GrowLauncher API listening on ${port}`));
