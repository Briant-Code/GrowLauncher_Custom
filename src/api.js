import express from "express";
import helmet from "helmet";
import bcrypt from "bcryptjs";
import { pool, initDb } from "./db.js";
import { createToken, requireAuth } from "./security.js";
import { toUserDto } from "./user.js";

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

// Shape confirmed from the supplied DEX:
// LoginRequest = { discord_id, password }
// LoginResponse = { success, message, token, user }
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
      user: toUserDto(row)
    });
  } catch (error) {
    console.error("login error:", error.message);
    return res.status(500).json({
      success: false, message: "Terjadi kesalahan server", token: "", user: null
    });
  }
});

// The app calls this endpoint without parameters. The DEX shows a numeric
// getDiscordId() value and falls back to 0 if this call fails.
app.get("/api/discord-id", (_req, res) => {
  const configured = Number.parseInt(process.env.PUBLIC_DISCORD_ID || "0", 10);
  res.json({ discord_id: Number.isFinite(configured) ? configured : 0 });
});

// The DEX declares GET /api/user. Keep the response authenticated and explicit.
app.get("/api/user", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, discord_id, username, display_name, role
       FROM app_users WHERE id = $1 LIMIT 1`,
      [req.auth.sub]
    );
    const row = result.rows[0];
    if (!row) return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan", user: null });
    return res.json({ success: true, message: "OK", user: toUserDto(row) });
  } catch (error) {
    console.error("user lookup error:", error.message);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan server", user: null });
  }
});

// Profile mutation contract is not fully represented in the supplied DEX subset.
// Do not silently accept writes with an invented schema.
app.all("/api/user/profile", (_req, res) => res.status(501).json({
  success: false,
  message: "Endpoint profil belum diimplementasikan: schema request lengkap belum tersedia."
}));

app.use("/api", (_req, res) => res.status(501).json({
  success: false,
  message: "Endpoint ini belum termasuk cakupan backend tahap pertama."
}));

const port = Number(process.env.PORT || 3000);
await initDb();
app.listen(port, "0.0.0.0", () => console.log(`GrowLauncher API listening on ${port}`));
