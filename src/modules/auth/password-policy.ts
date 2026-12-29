export const MIN_PASSWORD_LENGTH = 10;

// Passwords that meet the length rule and are still among the first guesses.
const COMMON = new Set([
  "password", "password1", "password12", "password123", "1234567890", "12345678910", "qwertyuiop",
  "letmein123", "plinth1234", "iloveyou12", "welcome123", "abcdefghij",
]);

/** Returns what is wrong with a password, or null. One rule set for register and password change. */
export function passwordProblem(password: unknown, email: string | undefined): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (email && password.toLowerCase() === email.toLowerCase()) return "Password must not be the email address.";
  if (COMMON.has(password.toLowerCase())) return "Password is too common. Choose something less guessable.";
  return null;
}
