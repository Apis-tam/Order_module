export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`${name} is not set. Copy .env.example to .env or set it in the environment.`);
    process.exit(1);
  }
  return value;
}
