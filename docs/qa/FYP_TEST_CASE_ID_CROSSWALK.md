# FYP II test case numbering crosswalk

The live FYP II report uses this sequence in Section 5.3 and its cross-references. A fresh document export confirmed all 16 case IDs in order. Original IDs identify the archived evidence. System Testing (`ST`) and Integration Testing (`IT`) have their own sequences.

| Sequential ID | Archived ID | Module |
| --- | --- | --- |
| TC-01 | TC-14 | Static Review |
| TC-02 | TC-15 | Static Review |
| TC-03 | TC-16 | Static Review |
| TC-04 | TC-13 | Static Review |
| TC-05 | TC-07 | Check Management |
| TC-06 | TC-08 | Check Management |
| TC-07 | TC-09 | Check Management |
| TC-08 | TC-10 | Check Management |
| TC-09 | TC-11 | Check Management |
| TC-10 | TC-12 | Check Management |
| TC-11 | TC-01 | Project Management |
| TC-12 | TC-02 | Project Management |
| TC-13 | TC-03 | Project Management |
| TC-14 | TC-04 | Project Management |
| TC-15 | TC-05 | Project Management |
| TC-16 | TC-06 | Project Management |

The fresh Stop-and-reopen attempt for TC-03 used packaged Windows Check `12c81a93-8c74-4b11-9b68-ecb26fadfeb7`. It finished in 9m15s with five displayed findings and coverage gaps. The last active observation at 9m03s showed four of six parts reviewed and no confirmed finding. The desktop retest is inconclusive because the Stop and reopen sequence could not be exercised after a confirmed live finding. The latest TC-10 status is Failed, reported by the project owner. Its exact failed checkpoint was unavailable for independent reproduction.

Commit `b8b7423` publishes supported findings from partially verified batches to the live Review journal and keeps the missing-excerpt notice visible in a saved finding. A direct question about the current project is answered from its saved record. The test suites for Review orchestration, conversation handling, Check, and conversation evidence passed on the release source. Packaged desktop acceptance for TC-03 and TC-10 remains open.

Windows x64 preview `v0.3.2` was published on 8 December 2026. The extracted installer contained the versioned Centinel executable, both packaged PDF workers passed, and the packaged sidecar returned HTTP 200 from its health endpoint. The GitHub release tag points to `b8b7423`. GitHub confirmed both uploaded asset digests. [Release and checksums](https://github.com/kongjiyu/centinel/releases/tag/v0.3.2)

GitHub Latest serves `v0.3.1` for macOS. Both published DMGs matched their GitHub SHA-256 digests and passed notarization, Gatekeeper, native launch and bundled sidecar health checks on matching Apple silicon and Intel runners. The macOS update manifest reports `0.3.1` and lists the signed archives for both architectures. This verification covers startup. The TC-03 and TC-10 changes belong to the Windows `v0.3.2` preview. FYP II Section 5.4 records the platform and build for each validation result. [macOS run](https://github.com/kongjiyu/centinel/actions/runs/48004913276) · [Latest stable release](https://github.com/kongjiyu/centinel/releases/latest)

The separate `v0.3.2` macOS validation run passed on Apple silicon. The Intel test disk image passed its integrity check and its bundled Codex CLI reported a version. The launched app did not return a healthy sidecar endpoint within the smoke-test window on two Intel runs. The cause remains unverified. No `v0.3.2` macOS installers were published. [Trial run](https://github.com/kongjiyu/centinel/actions/runs/48004609577)

The local Windows x64 `v0.3.3` preview passed installer extraction, both packaged PDF worker checks and packaged sidecar health. The compiled frontend and extracted sidecar use the current hosted production configuration. Hosted authentication health returned HTTP 200. A controlled provider test ran three independent file batches concurrently within one Code Review, held a second Review in the queue and stopped admitting batches after a provider quota pause. The Windows TC-03 and TC-10 desktop acceptance verdicts remain pending. Use the [desktop retest steps](../../evidence/windows-release/2026-12-08-v0.3.3/desktop-retest.md).
