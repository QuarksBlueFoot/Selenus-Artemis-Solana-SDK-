# V1 measurement benchmark

The optional JVM test compares the **current** native V1 compiler's materialization path against the current structural measurement path. It uses the same 24 instructions, shared account keys, payer, resource settings and payload widths. It does not sign, serialize, perform RPC or compare competing SDKs.

```sh
ARTEMIS_BENCH=1 ./gradlew :artemis-vtx:jvmTest \
  --tests '*V1MeasurementBenchmarkTest' --rerun-tasks --info
```

The test checks footprint equivalence before measurement, warms up both paths, alternates their order in five 100,000-iteration samples, and prints median elapsed nanoseconds and JVM thread-allocated bytes per operation when available. It checks the accumulated result to ensure both paths do equal logical work. The test has no timing threshold because JVM, hardware, JIT and GC vary. Record the source revision, JVM version, CPU, heap, workload and raw samples for published comparisons.

This workload is distinct from the isolated historical-algorithm harness; neither should be treated as a benchmark of end-to-end transaction latency. Competitor evaluation needs equivalent formats, account roles, payloads, validity checks, cold/warm conditions, signing and serialization boundaries, and pinned versions. Separate network latency from local execution.

No full native benchmark result is claimed until the test can execute against all real SDK dependencies.

## Incremental topology probes

The same opt-in test class also compares a fresh structural scan of a 24-instruction accepted bin plus one candidate with a cached union of the two already-scanned topologies. It verifies exact signed wire footprints and uses the same alternating warmup/sample and allocation measurement approach. This measures the repeated bin-probe operation only; summary construction, budget resolution, final encoding, signing, plan traversal and network execution are outside the cached-union sample. A complete planner benchmark must include those costs. Do not extrapolate these results to application throughput or competing SDKs.

An isolated JVM harness with test dependency types measured a median 4.085 microseconds and 2,328 allocated bytes for a fresh scan, versus 0.132 microseconds and 32 allocated bytes for a cached union on that repeated workload. The actual two topology/analysis sources were compiled in that harness; 40,000 randomized append/probe comparisons passed. These are historical scoped observations, not a full SDK result. Rerun the native workload with real dependencies and record the environment before publishing comparative numbers.
