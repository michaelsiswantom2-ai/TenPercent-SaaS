process.env.DATABASE_URL ??= "postgres://unused";
process.env.APP_URL ??= "http://localhost:3000";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret";
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
