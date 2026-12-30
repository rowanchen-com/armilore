// Match Rust char counts and UTF-8 byte lengths, including non-BMP characters.
const utf8 = new TextEncoder();

export const MEMBER_PASSWORD = { min: 8, max: 1024 };
export const NEW_PASSWORD = { min: 12, max: 256 };

export function validMemberName(name: string) {
  return Array.from(name).length >= 3 && utf8.encode(name).length <= 100 && !/\p{Cc}/u.test(name);
}

export function validPassword(value: string, rule: typeof NEW_PASSWORD) {
  return (
    Array.from(value).length >= rule.min &&
    utf8.encode(value).length <= rule.max &&
    /\P{White_Space}/u.test(value)
  );
}
