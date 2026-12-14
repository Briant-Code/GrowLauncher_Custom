import jwt from "jsonwebtoken";

const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) {
  throw new Error("JWT_SECRET must be set to a random value of at least 32 characters");
}

export function createToken(user) {
  return jwt.sign(
    { sub: String(user.id), discord_id: user.discord_id, role: user.role },
    secret,
    { expiresIn: process.env.JWT_EXPIRES_IN || "7d", issuer: "growlauncher-private" }
  );
}

export function requireAuth(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return res.status(401).json({ success: false, message: "Token tidak ditemukan" });

  try {
    req.auth = jwt.verify(token, secret, { issuer: "growlauncher-private" });
    next();
  } catch {
    return res.status(401).json({ success: false, message: "Token tidak valid atau kedaluwarsa" });
  }
}
