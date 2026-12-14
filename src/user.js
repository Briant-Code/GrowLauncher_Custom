export function toUserDto(row) {
  return {
    username: row.username,
    name: row.display_name,
    role: row.role,
    // The supplied DEX model declares this field as a 32-bit integer.
    // This is the app's local database user ID, not the Discord snowflake.
    discord_id: Number(row.id)
  };
}
