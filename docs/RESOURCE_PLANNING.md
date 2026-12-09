# Resource-aware transaction planning

TransactionPlanner measures exact wire constraints and optionally packs against explicit resource estimates. This is useful when instructions fit the packet but their combined execution cost is likely to exceed the configured budget. The SDK does not infer program execution cost from an IDL, discriminator, byte size, or account count.

## Use measured profiles

The following fragment assumes the application has measured its instruction under representative account states and has selected appropriate limits and headroom.

```kotlin
import com.selenus.artemis.vtx.InstructionResourceEstimate
import com.selenus.artemis.vtx.InstructionResourceProfile
import com.selenus.artemis.vtx.InstructionResourceProfiles
import com.selenus.artemis.vtx.PlanResourcePolicy
import com.selenus.artemis.vtx.PlanExecutionPolicy
import com.selenus.artemis.vtx.PlanAccountPolicy
import com.selenus.artemis.vtx.TxConfig
import com.selenus.artemis.vtx.execute

val profiles = InstructionResourceProfiles(listOf(
    InstructionResourceProfile(
        programId, instructionDiscriminator,
        InstructionResourceEstimate(measuredComputeUnits, measuredLoadedBytes)
    )
))
val config = TxConfig()
val planner = engine.planner(payer.publicKey, config)
    .withResourcePolicy(PlanResourcePolicy(
        maxComputeUnits = 1_000_000,
        maxLoadedAccountBytes = 16L * 1024 * 1024,
        reserve = InstructionResourceEstimate(extraComputeUnits, extraLoadedBytes),
        estimate = profiles::estimate
    ))
val plan = planner.plan(instructions)
val result = engine.execute(plan, listOf(payer), config = config,
    policy = PlanExecutionPolicy(accountPolicy = PlanAccountPolicy.STATE_AWARE))
```

The policy is optional; planners created without it keep their existing wire-only packing behavior. withResourcePolicy returns a new planner. The estimator receives each native Instruction, so generated Kotlin builders and handwritten programs use the same execution path. A profile matches a program ID and the first 1 to 64 bytes of instruction data. The trie copies registered key material into its own representation and does not retain the registration buffers. Matching needs no payload slice. Duplicate and overlapping prefixes within a program are rejected in either insertion order. Truncated or unknown prefixes return null.

Use a deterministic estimator callback rather than a fixed profile when cost depends on the instruction arguments, chunk length or known account state. In particular, packed builders and their estimates must be monotonic in fit for each offset. Keep instruction buffers and configuration stable throughout planning. Profile keys are not evidence of program deployment identity or correctness; update profiles after program upgrades and material state changes.

## Ceilings and estimates

The default compute ceiling is 1.4 million CUs. A loaded-account ceiling is optional, up to the current 64 MiB transaction limit. Each provided estimate is nonnegative. Explicit TxConfig compute and loaded-account caps further restrict the corresponding configured planning ceilings. The per-transaction reserve counts once, not once per instruction. Supply estimates for all input instructions, including inline ComputeBudget instructions, and reserve any additional overhead from synthesized budget instructions, durable nonces and account loading.

When the loaded-account ceiling is enabled, a loaded-byte hint is required for each instruction. The planner sums these estimates even when accounts overlap. This can overcount repeated loads; it is not exact validator loaded-account accounting. Missing hints raise MissingInstructionResourceEstimateException unless unknownEstimate supplies the missing cost. A compute-only policy does not measure loaded-account cost.

An estimated fit is not proof of execution. The planner does not rewrite the transaction header, enforce an execution limit that was only supplied as a planning ceiling, infer implicit inline-budget limits, or disable simulation. Retain the normal simulation and safety policy; if you need an actual lower execution ceiling, set the corresponding TxConfig field (and avoid contradictory inline budgets). A previously measured profile can understate new execution cost, particularly after changes in runtime features or CPI behavior.

## Packing behavior

Sequence and atomic semantics remain intact. Resource totals accumulate on accepted bins. Each candidate is estimated independently, then tested against the existing totals without estimating the accepted prefix again. The same constraints apply before either the incremental V1 footprint or full alternate-format measurement. Packed probes retain the chosen candidate. Estimates and arithmetic use nonnegative saturated sums so overflow cannot create a false fit. An atomic group that exceeds a ceiling fails instead of splitting.

The dependency-aware executor still derives account access from the native instructions, and the explicit plan graph determines semantic ordering. An independent cancelled task cancels the plan and its siblings; this does not imply that previously submitted transactions were reversed or rejected. Reconcile known transaction IDs before resuming.

## Validation

The isolated Kotlin/JVM resource-policy harness passed 100,000 randomized comparisons against BigInteger arithmetic, including overflow and reserve boundaries. The isolated prefix registry passed 100,000 randomized matches against a linear reference, plus ambiguity, truncation and registration-buffer mutation checks. The scheduler regression passed 100 independent-child cancellation cases, sibling cleanup, nested dependency order and a 1,000-task bounded-admission check. These harnesses used test dependency types; tested production source files match the committed Git blobs.

The full SDK tests are in PlanResourcesTest, InstructionResourceProfilesTest, TransactionPlannerTest, GeneratedClientTest and PlanSchedulingTest. Run them using the normal artemis-vtx JVM gate. The generated fixture uses synthetic costs. Full native integration, Android and competitive performance measurements are still required; the isolated correctness checks are not a benchmark or a proof of competitor superiority.
