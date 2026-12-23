import * as utilsModule from '../utils/index.js';
import type { BenchmarkOptions, BenchmarkReport } from '../types.js';

export type UtilsModule = typeof utilsModule;

export interface BenchmarksModule {
  runBenchmarks(options?: BenchmarkOptions): Promise<BenchmarkReport>;
  formatBenchmarkReport(report: BenchmarkReport): string;
}

export async function loadUtilsModule(): Promise<UtilsModule> {
  return utilsModule;
}

export async function loadBenchmarksModule(): Promise<BenchmarksModule> {
  const url = new URL('../../benchmarks/run.js', import.meta.url).href;
  try {
    return (await import(url)) as BenchmarksModule;
  } catch (err) {
    throw new Error(
      `Benchmarks module is not available at "${url}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
