export function toLoginUserDto(row) {
  return {
    username: row.username,
    name: row.display_name,
    role: row.role,
    // The supplied LoginResponse model uses a 32-bit integer for discord_id.
    // This value is the local app user ID, not the Discord snowflake.
    discord_id: Number(row.id)
  };
}

export function toUserModel(row) {
  return {
    bio: row.bio ?? "",
    // Keep the Discord snowflake as a decimal string to avoid JS precision loss.
    discord_id: String(row.discord_id),
    id: Number(row.id),
    motto: row.motto ?? "",
    name: row.display_name,
    profile_url: row.profile_url ?? "",
    role: row.role,
    username: row.username
  };
}
