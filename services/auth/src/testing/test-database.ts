const TEST_WORD = /(^|[_-])test($|[_-])/i;

export function assertDisposableDatabase(url: string): void {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!TEST_WORD.test(name)) {
    throw new Error(`TEST_DATABASE_URL must name a disposable test database (e.g. seventh_vote_test), got "${name}"`);
  }
}
