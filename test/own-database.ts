import { openPostgres } from "@/lib/db/drivers";

/**
 * A database of its own on the throwaway test server (the given one's name plus `suffix`, so it still
 * says "spiral_test"), made fresh: test files that rebuild the spiral schema run side by side, and two
 * of them dropping it in the same database break each other. Returns its address.
 */
export async function ownDatabase(url: string, suffix: string): Promise<string> {
  const own = new URL(url);
  const name = `${own.pathname.slice(1)}_${suffix}`;
  if (!/^[a-z0-9_]+$/.test(name) || !name.includes("spiral_test")) throw new Error(`Not a test database name: ${name}`);
  const admin = openPostgres(url);
  try {
    await admin.exec(`drop database if exists ${name} with (force)`);
    await admin.exec(`create database ${name}`);
  } finally {
    await admin.close();
  }
  own.pathname = `/${name}`;
  return own.toString();
}
