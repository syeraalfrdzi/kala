// The check runner every suite uses. Each suite runs in its own process, so
// the counter is never shared between suites.
let pass = 0;

export const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  try {
    await fn();
    pass++;
    console.log('  ok  ', name);
  } catch (e) {
    console.error('  FAIL', name, '\n       ', (e as Error).message);
    process.exitCode = 1;
  }
};

export const report = (): void => console.log(`\n${pass} checks passed`);
