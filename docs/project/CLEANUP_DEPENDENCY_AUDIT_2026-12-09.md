# Centinel cleanup dependency audit

Reviewed development checkout `d75e219` with the Sample Shop governance edits. This report records findings for that checkout. Re-run the checks against the branch being cleaned before applying the [deletion backlog](CLEANUP_BACKLOG_2026-12-09.md). All 154 proposed files are mapped below. Cleanup is on hold.

## Decision summary

| Finding | Evidence | Cleanup decision |
|---|---|---|
| No listed file contributes a module to the current frontend runtime bundle | Read-only Vite build emitted 12 chunks. None contained a listed file. The HTML favicon points to `public/assets/orin-aperture.svg`. | Retired presentation code can be considered for removal after the dependency and capability checks below. |
| Deleting the whole list breaks the frontend build | TypeScript reported zero diagnostics on the current tree and 12 in a compiler-only simulation that hid all 154 files. The unresolved imports point to four listed modules. | Resolve the shared client and contract test imports before deleting the four modules. |
| Readiness and collaborator management had dedicated UI in the retired Project Detail page | The current Project conversation does not mount `ProjectReadinessCard` or `ProjectMembersPanel`. The authenticated Readiness and project-members APIs remain. | Make an explicit decision about the old controls before deleting their last screen implementation. |
| Some old controls still represent supported records or APIs | Modern Check and conversation continue to read static sessions, harness events, Browser runs, screenshots and reports. Dashboard onboarding still starts a Dynamic mission/run. | Preserve the shared sidecar services, contracts, stored records and regression tests exercised by current workflows. |
| Docs still send readers to legacy UI | The root README embeds eight listed screenshots. Dated project/review docs point to historical QA scripts. `AGENTS.md` documents the retired GitHub scheduler as current. | Update current instructions when cleanup resumes and preserve the historical meaning of dated reports. |

## Current feature inventory

These surfaces are mounted, exposed by the current router, or called by a current entry point. Feature availability depends on project data and provider settings.

| Current feature | Current entry point or implementation | Relationship to the cleanup list |
|---|---|---|
| Sign-in and account switching | `AuthScreen.tsx`, app shell and Supabase auth | No listed runtime module. |
| Start and project creation | `screens/check/StartScreen.tsx`, sidebar and `ProjectCreateModal.tsx` | Replaces the old project directory and standalone Review/Dynamic forms. Covers local and connected sources, document attachment, project selection, Check modes and Sample Shop. |
| Check history, search and project navigation | `components/AppShell.tsx`, `check/store.ts`, `navigation/screenHash.ts` | Supersedes old Review/test directories and pinned-project helper. Preserve bookmark redirects and their tests. |
| Live and saved Code Checks | `screens/check/CheckScreen.tsx`, `check/runner.ts`, `check/live.ts`, `check/useCheckData.ts` | Replaces old progress toast, standalone Activity and Review Playground screens. Uses the shared Review and harness APIs. |
| Live and saved Browser Checks, startup questions and independent assertions | `screens/check/BrowserTiles.tsx`, `StartupQuestionDialog.tsx`, `screens/project/CheckWorkActivity.tsx` | Replaces standalone Auto test and run pages. Same Browser services still run. |
| Result, findings, frozen source and Browser evidence | `CheckScreen.tsx`, `ProjectOverview.tsx`, `ConversationEvidence.tsx`, `RunTimeline.tsx` | Replaces standalone finding and screenshot screens for current checks. Keep the saved evidence readers. |
| Unit test summaries | `screens/check/UnitTestsSummary.tsx`, `CheckScreen.tsx`, `ProjectOverview.tsx` | The listed Dynamic unit panel is the older manual launch, history and export UI. Current summaries have their own component. |
| Project conversation and expanded overview | `screens/project/ProjectConversationScreen.tsx`, `ProjectSidePanel.tsx` | Covers requests, permission modes, cited evidence, saved activity, checks, retries and project summary. Replaces tabbed Project Detail. |
| Project sources, connector sync and index status | `ProjectManage.tsx`, `CheckSourceLibrary.tsx`, `SourceIndexStatus.tsx`, `connectedSourceReconciliation.ts`, `repositoryIndexSync.ts` | Active scheduler handles GitHub, Drive and Slack. The two listed provider-specific schedulers are superseded. |
| Requirements, mappings and coding rules | `ProjectManage.tsx` and the separate `#/requirements?projectId=…` route in `App.tsx` | The project panel shows document-backed requirements. The routable standalone Requirements screen still handles candidates, mappings and rules. Its screenshot is listed. |
| Dashboard, Help and Sample Shop onboarding | `DashboardScreen.tsx`, `HelpScreen.tsx`, `OnboardingWizard.tsx` | Help opens the setup guide on Dashboard. Onboarding still calls legacy-named Dynamic mission/run methods through the shared client. |
| Reporting and exports | `CheckScreen.tsx`, `ProjectSidePanel.tsx`, `check/exportCheckSummary.ts` | Current project export and Check summary use their own code. The old Dynamic report snapshot UI and local save helper are listed. |
| Settings, provider usage, connectors, profile and update | `SettingsScreen.tsx`, `ProfileScreen.tsx`, `UpdatePrompt.tsx` | These are current. Settings provider usage is separate from the old per-Review Usage Details widget. |
| Artifact Readiness assessment | `sidecar/src/readiness/` and authenticated project Readiness routes | API and assessment engine remain. The card and findings adapter are already outside the deletion list. The last screen that wired them in is listed. |

### Build blockers to resolve first

| Listed file | Retained dependency | Impact and next step |
|---|---|---|
| `centinel/src/dynamic/limits.ts` | `api/client.ts` lines 633, 637, 638 and 640 | File permission and fixture types. Keep the types, reuse the matching types in `dynamic/contracts.ts` after checking parity, or remove the legacy client methods in a separate reviewed change. |
| `centinel/src/dynamic/staticContextStub.ts` | `api/client.ts` line 742 and `contracts/sidecarParity.test.ts` line 27 | Type for the frozen Review-to-Dynamic context API. Resolve the client signature and adjust parity coverage together. |
| `centinel/src/dynamic/coverage.ts` | `contracts/sidecarParity.test.ts` line 28 | Remove only the retired helper comparison if deleting the frontend copy. Retain the shared contract suite. |
| `centinel/src/dynamic/regression.ts` | `contracts/sidecarParity.test.ts` line 29 | Same test constraint for the baseline comparison types. |

### Capabilities with incomplete desktop migration

- **Artifact governance.** Removing `ProjectDetailScreen.tsx` removes the last existing wiring for the Readiness card and its findings. Its backend still receives source and requirement events. Requirements extraction and coding-rule management remain independently available.
- **Collaborator management.** The old tabbed project page hosts the dedicated member panel. Project options still support project editing. Membership APIs and access controls have separate lifecycles.
- **Review controls and older Browser tools.** Modern results cover current Check evidence and project report exports. The old UI also includes human Review decisions, per-Review usage, manual unit runs, environment/session setup, private inputs, file transfers, pinned regression comparisons and standalone report snapshots. The audit found no mounted replacement for those particular old controls.
- **Old links.** Current redirects read the project ID and open the project conversation, or open New Check when the ID is absent. The redirect loses the original Review, finding or run selection. This is current behavior, independent of deleting the retired components.

## File-by-file inventory

### Review setup, directories and progress (26)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/src/components/RecentReviews.css` | Styles for recent standalone Reviews list |  |
| `centinel/src/components/RecentReviews.tsx` | Recent standalone Reviews list |  |
| `centinel/src/components/ReviewProgressView.test.tsx` | Tests standalone Review status and stages |  |
| `centinel/src/components/ReviewProgressView.tsx` | Standalone Review status and stages |  |
| `centinel/src/components/ReviewToast.css` | Styles for floating standalone Review progress and completion |  |
| `centinel/src/components/ReviewToast.test.tsx` | Tests floating standalone Review progress and completion |  |
| `centinel/src/components/ReviewToast.tsx` | Floating standalone Review progress and completion |  |
| `centinel/src/components/ReviewToastCollapsed.tsx` | Compact floating Review progress |  |
| `centinel/src/components/ReviewToastComplete.tsx` | Floating Review completion state |  |
| `centinel/src/components/ReviewToastExpanded.tsx` | Expanded floating Review progress |  |
| `centinel/src/components/reviewToastStages.ts` | Stage labels and status for the floating Review popup |  |
| `centinel/src/context/ActiveReviewContext.tsx` | Shared state for the standalone active Review |  |
| `centinel/src/hooks/useActiveReview.test.tsx` | Tests track standalone Review status and manage progress controls |  |
| `centinel/src/hooks/useActiveReview.tsx` | Track standalone Review status and manage progress controls |  |
| `centinel/src/reviewEstimate.test.ts` | Tests estimate Review work for the old setup flow |  |
| `centinel/src/reviewEstimate.ts` | Estimate Review work for the old setup flow |  |
| `centinel/src/reviewList.test.ts` | Tests standalone Review list projection and sorting |  |
| `centinel/src/reviewList.ts` | Standalone Review list projection and sorting |  |
| `centinel/src/screens/ActivityDirectoryScreen.test.tsx` | Tests combined directory for standalone Reviews and Dynamic tests |  |
| `centinel/src/screens/ActivityDirectoryScreen.tsx` | Combined directory for standalone Reviews and Dynamic tests |  |
| `centinel/src/screens/ReviewEntryScreen.css` | Styles for standalone Review creation, goal, scope and comparison setup |  |
| `centinel/src/screens/ReviewEntryScreen.test.tsx` | Tests standalone Review creation, goal, scope and comparison setup |  |
| `centinel/src/screens/ReviewEntryScreen.tsx` | Standalone Review creation, goal, scope and comparison setup |  |
| `centinel/src/screens/ReviewsListScreen.css` | Styles for paginated and filtered standalone Review directory |  |
| `centinel/src/screens/ReviewsListScreen.test.tsx` | Tests paginated and filtered standalone Review directory |  |
| `centinel/src/screens/ReviewsListScreen.tsx` | Paginated and filtered standalone Review directory |  |

### Review detail, findings and frozen evidence (24)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/src/components/EvidenceFileLabel.css` | Styles for path and line display in Review narrative citations |  |
| `centinel/src/components/EvidenceFileLabel.tsx` | Path and line display in Review narrative citations |  |
| `centinel/src/components/FrozenReviewSources.css` | Styles for review-owned frozen file manifest and source preview |  |
| `centinel/src/components/FrozenReviewSources.test.tsx` | Tests review-owned frozen file manifest and source preview |  |
| `centinel/src/components/FrozenReviewSources.tsx` | Review-owned frozen file manifest and source preview |  |
| `centinel/src/components/ReviewAnalysisScope.test.tsx` | Tests feature and path coverage UI for a Review |  |
| `centinel/src/components/ReviewAnalysisScope.tsx` | Feature and path coverage UI for a Review |  |
| `centinel/src/components/ReviewNarrative.tsx` | Read-friendly Review activity narrative with evidence citations |  |
| `centinel/src/components/ReviewUsageDetails.css` | Styles for detailed token and stage usage presentation |  |
| `centinel/src/components/ReviewUsageDetails.test.tsx` | Tests detailed token and stage usage presentation |  |
| `centinel/src/components/ReviewUsageDetails.tsx` | Detailed token and stage usage presentation | Current Settings shows provider usage. The retired widget exposes more detailed per-Review breakdowns. |
| `centinel/src/components/ReviewUseCases.tsx` | Review use cases and associated coverage presentation |  |
| `centinel/src/findingRecheck.test.ts` | Tests legacy standalone finding re-check behavior and state |  |
| `centinel/src/findingRecheck.ts` | Legacy standalone finding re-check behavior and state |  |
| `centinel/src/reviewActivityCache.test.ts` | Tests cache saved standalone Review Activity on refresh |  |
| `centinel/src/reviewActivityCache.ts` | Cache saved standalone Review Activity on refresh |  |
| `centinel/src/reviewHandover.test.ts` | Tests build standalone Review handoff context |  |
| `centinel/src/reviewHandover.ts` | Build standalone Review handoff context |  |
| `centinel/src/screens/ReviewActivityScreen.css` | Styles for standalone Review Overview, Activity and focused Finding Detail, including human decisions |  |
| `centinel/src/screens/ReviewActivityScreen.test.tsx` | Tests standalone Review Overview, Activity and focused Finding Detail, including human decisions |  |
| `centinel/src/screens/ReviewActivityScreen.tsx` | Standalone Review Overview, Activity and focused Finding Detail, including human decisions | Current Check and project views show saved results and evidence. Human approval and per-Review usage need separate scope decisions. |
| `centinel/src/screens/ReviewPlaygroundScreen.css` | Styles for standalone view of Review harness events and execution stages |  |
| `centinel/src/screens/ReviewPlaygroundScreen.test.tsx` | Tests standalone view of Review harness events and execution stages |  |
| `centinel/src/screens/ReviewPlaygroundScreen.tsx` | Standalone view of Review harness events and execution stages |  |

### Tabbed project details and directory (10)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/src/components/ProjectMembersPanel.css` | Styles for collaborator list and membership controls from the old project page |  |
| `centinel/src/components/ProjectMembersPanel.test.tsx` | Tests collaborator list and membership controls from the old project page |  |
| `centinel/src/components/ProjectMembersPanel.tsx` | Collaborator list and membership controls from the old project page | Migration decision. Sole old collaborator-management panel. Backend membership routes remain. |
| `centinel/src/hooks/usePinnedProjects.ts` | Store device-local pins for the old directory |  |
| `centinel/src/screens/ProjectDetailScreen.css` | Styles for old tabbed Project page for sources, Readiness, risk, findings, collaborators, settings and activity | Includes regressions for functionality previously on this page. |
| `centinel/src/screens/ProjectDetailScreen.test.tsx` | Tests old tabbed Project page for sources, Readiness, risk, findings, collaborators, settings and activity | Includes regressions for functionality previously on this page. |
| `centinel/src/screens/ProjectDetailScreen.tsx` | Old tabbed Project page for sources, Readiness, risk, findings, collaborators, settings and activity | Preserve or deliberately retire the old Readiness, collaborator and risk UI capabilities before treating them as migrated. |
| `centinel/src/screens/ProjectsScreen.css` | Styles for old All Projects directory |  |
| `centinel/src/screens/ProjectsScreen.test.tsx` | Tests old All Projects directory |  |
| `centinel/src/screens/ProjectsScreen.tsx` | Old All Projects directory |  |

### Dynamic workspace setup and saved tests (33)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/src/dynamic/checkDraft.test.ts` | Tests build validation criteria from the old Dynamic editor |  |
| `centinel/src/dynamic/checkDraft.ts` | Build validation criteria from the old Dynamic editor |  |
| `centinel/src/dynamic/context.ts` | Validate attached Static Review context in the old browser UI |  |
| `centinel/src/dynamic/dynamicRuntimeParity.test.ts` | Compare retired frontend Dynamic helper behavior with sidecar implementations | Remove with the frontend copies only after retaining modern contract and sidecar coverage. |
| `centinel/src/dynamic/limits.ts` | Browser upload/download allowance and file-transfer types | Build blocker. Shared API client uses these types. |
| `centinel/src/dynamic/savedTests.ts` | Build saved test entries for the Dynamic workspace |  |
| `centinel/src/dynamic/staticContextStub.ts` | Fictional and saved Review context shapes for the old Dynamic workspace | Build blocker. Shared API client and retained contract test reference this module. |
| `centinel/src/screens/DynamicActionPermissions.test.tsx` | Tests configure permitted browser interactions and selector rules |  |
| `centinel/src/screens/DynamicActionPermissions.tsx` | Configure permitted browser interactions and selector rules |  |
| `centinel/src/screens/DynamicContextPanel.tsx` | Attach and acknowledge frozen Review context to a Dynamic test |  |
| `centinel/src/screens/DynamicDownloadPanel.test.tsx` | Tests configure browser download permissions |  |
| `centinel/src/screens/DynamicDownloadPanel.tsx` | Configure browser download permissions |  |
| `centinel/src/screens/DynamicEnvironmentPanel.test.tsx` | Tests manage browser target profiles, variables, preflight and test data lifecycle |  |
| `centinel/src/screens/DynamicEnvironmentPanel.tsx` | Manage browser target profiles, variables, preflight and test data lifecycle |  |
| `centinel/src/screens/DynamicFormExpectation.tsx` | Author guided form-result expectations |  |
| `centinel/src/screens/DynamicHookPanel.test.tsx` | Tests set up preparation and cleanup commands and view their receipts |  |
| `centinel/src/screens/DynamicHookPanel.tsx` | Set up preparation and cleanup commands and view their receipts |  |
| `centinel/src/screens/DynamicPrivateInputs.test.tsx` | Tests configure private input grants for browser interactions |  |
| `centinel/src/screens/DynamicPrivateInputs.tsx` | Configure private input grants for browser interactions |  |
| `centinel/src/screens/DynamicSavedTests.test.tsx` | Tests list and operate on saved Dynamic missions |  |
| `centinel/src/screens/DynamicSavedTests.tsx` | List and operate on saved Dynamic missions |  |
| `centinel/src/screens/DynamicSessionPanel.test.tsx` | Tests manage captured signed-in browser sessions |  |
| `centinel/src/screens/DynamicSessionPanel.tsx` | Manage captured signed-in browser sessions |  |
| `centinel/src/screens/DynamicTestForm.css` | Styles for standalone Dynamic request input form |  |
| `centinel/src/screens/DynamicTestForm.test.tsx` | Tests standalone Dynamic request input form |  |
| `centinel/src/screens/DynamicTestForm.tsx` | Standalone Dynamic request input form |  |
| `centinel/src/screens/DynamicUploadPanel.test.tsx` | Tests manage local test files and browser upload permissions |  |
| `centinel/src/screens/DynamicUploadPanel.tsx` | Manage local test files and browser upload permissions |  |
| `centinel/src/screens/DynamicWorkspaceAuthorization.test.tsx` | Tests authorize a local workspace and commands for a Dynamic environment |  |
| `centinel/src/screens/DynamicWorkspaceAuthorization.tsx` | Authorize a local workspace and commands for a Dynamic environment |  |
| `centinel/src/screens/DynamicWorkspaceScreen.css` | Styles for standalone Dynamic Testing workspace for guided setup, saved tests, runs and results |  |
| `centinel/src/screens/DynamicWorkspaceScreen.test.tsx` | Tests standalone Dynamic Testing workspace for guided setup, saved tests, runs and results |  |
| `centinel/src/screens/DynamicWorkspaceScreen.tsx` | Standalone Dynamic Testing workspace for guided setup, saved tests, runs and results |  |

### Dynamic runs, evidence, reports and unit tests (38)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/src/components/EvidenceScreenshot.test.tsx` | Tests present a screenshot item in legacy evidence UI |  |
| `centinel/src/components/EvidenceScreenshot.tsx` | Present a screenshot item in legacy evidence UI |  |
| `centinel/src/dynamic/coverage.ts` | Frontend copy of old Dynamic requirement coverage logic | Build blocker. Retained contract test checks this frontend copy. |
| `centinel/src/dynamic/findingDraft.test.ts` | Tests construct finding and remediation inputs in the old Dynamic workspace |  |
| `centinel/src/dynamic/findingDraft.ts` | Construct finding and remediation inputs in the old Dynamic workspace |  |
| `centinel/src/dynamic/regression.ts` | Frontend copy of old Dynamic baseline comparison logic | Build blocker. Retained contract test checks this frontend copy. |
| `centinel/src/dynamic/saveDownloadedCopy.test.ts` | Tests export a saved local download from the old run UI |  |
| `centinel/src/dynamic/saveDownloadedCopy.ts` | Export a saved local download from the old run UI |  |
| `centinel/src/dynamic/saveReport.test.ts` | Tests export standalone Dynamic or unit run report snapshots |  |
| `centinel/src/dynamic/saveReport.ts` | Export standalone Dynamic or unit run report snapshots |  |
| `centinel/src/screens/DynamicCoveragePanel.test.tsx` | Tests requirement coverage reported from a saved Dynamic run |  |
| `centinel/src/screens/DynamicCoveragePanel.tsx` | Requirement coverage reported from a saved Dynamic run |  |
| `centinel/src/screens/DynamicExplorationPanel.test.tsx` | Tests saved exploratory scope and visits for a Dynamic run |  |
| `centinel/src/screens/DynamicExplorationPanel.tsx` | Saved exploratory scope and visits for a Dynamic run |  |
| `centinel/src/screens/DynamicFindingsPanel.test.tsx` | Tests review, remediate and verify old Dynamic findings |  |
| `centinel/src/screens/DynamicFindingsPanel.tsx` | Review, remediate and verify old Dynamic findings |  |
| `centinel/src/screens/DynamicRegressionPanel.test.tsx` | Tests display pinned baseline comparisons |  |
| `centinel/src/screens/DynamicRegressionPanel.tsx` | Display pinned baseline comparisons |  |
| `centinel/src/screens/DynamicReportsPanel.test.tsx` | Tests list and open saved Dynamic and unit report snapshots |  |
| `centinel/src/screens/DynamicReportsPanel.tsx` | List and open saved Dynamic and unit report snapshots |  |
| `centinel/src/screens/DynamicRunHistory.tsx` | List and select saved Dynamic runs |  |
| `centinel/src/screens/DynamicSessionScreen.css` | Styles for standalone browser session progress, outcome and evidence |  |
| `centinel/src/screens/DynamicSessionScreen.test.tsx` | Tests standalone browser session progress, outcome and evidence |  |
| `centinel/src/screens/DynamicSessionScreen.tsx` | Standalone browser session progress, outcome and evidence |  |
| `centinel/src/screens/DynamicUnitPanel.test.tsx` | Tests manual unit-run setup, results and reports in old Dynamic workspace |  |
| `centinel/src/screens/DynamicUnitPanel.tsx` | Manual unit-run setup, results and reports in old Dynamic workspace | Current Check still shows repository unit results. The old manual launch and reports UI is separate. |
| `centinel/src/screens/DynamicUsabilityPanel.test.tsx` | Tests edit usability expectations and show run observations |  |
| `centinel/src/screens/DynamicUsabilityPanel.tsx` | Edit usability expectations and show run observations |  |
| `centinel/src/screens/EvidenceBrowser.test.tsx` | Tests standalone browser session evidence gallery |  |
| `centinel/src/screens/EvidenceBrowser.tsx` | Standalone browser session evidence gallery | Check and project conversation show saved Browser evidence. The generic old session gallery has no direct modern equivalent verified. |
| `centinel/src/screens/RunDownloadedFiles.test.tsx` | Tests list and save downloaded files from an old browser run |  |
| `centinel/src/screens/RunDownloadedFiles.tsx` | List and save downloaded files from an old browser run |  |
| `centinel/src/screens/RunEvidencePanel.test.tsx` | Tests review recorded run evidence in the old workspace |  |
| `centinel/src/screens/RunEvidencePanel.tsx` | Review recorded run evidence in the old workspace |  |
| `centinel/src/screens/autotest/AutoTest.css` | Styles for the standalone Auto test panel |  |
| `centinel/src/screens/autotest/AutoTestLiveGrid.tsx` | Standalone Auto test live-grid layout |  |
| `centinel/src/screens/autotest/AutoTestPanel.test.tsx` | Tests plan and run Auto tests in the standalone browser UI |  |
| `centinel/src/screens/autotest/AutoTestPanel.tsx` | Plan and run Auto tests in the standalone browser UI |  |

### Superseded source schedulers (4)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/src/integrations/githubReconciliation.test.ts` | Tests old GitHub-only periodic source checker |  |
| `centinel/src/integrations/githubReconciliation.ts` | Old GitHub-only periodic source checker | Current GitHub sync uses connectedSourceReconciliation.ts. Update stale AGENTS.md references. |
| `centinel/src/integrations/slackReconciliation.test.ts` | Tests old Slack-only periodic source checker |  |
| `centinel/src/integrations/slackReconciliation.ts` | Old Slack-only periodic source checker | Current Slack sync uses connectedSourceReconciliation.ts, including continuation for saved partial runs. |

### Documentation, screenshots and QA tools (16)

| Proposed file | Intent | Flag |
|---|---|---|
| `docs/archive/PROJECT_PLAN.md` | Archived product and delivery plan with superseded provider assumptions | Linked from docs/DEVELOPMENT_PLAN.md. Update the link if removed. |
| `docs/archive/design-qa.md` | Archived design QA notes |  |
| `docs/review/review-workflow-prototype.html` | Static HTML prototype of the old standalone Review flow |  |
| `docs/screenshots/create-project.jpg` | README screenshot of the older project creation form |  |
| `docs/screenshots/dynamic-test-passed.jpg` | README screenshot of a standalone Dynamic test verdict |  |
| `docs/screenshots/finding-detail.jpg` | README screenshot of old standalone Finding Detail |  |
| `docs/screenshots/findings.jpg` | README screenshot of the old tabbed project Findings list |  |
| `docs/screenshots/requirements.jpg` | README screenshot of candidate confirmation. Requirements remains a current route | The active Requirements route survives. Replace the old README screenshot and keep that route. |
| `docs/screenshots/review-overview.jpg` | README screenshot of Review Overview and approval |  |
| `docs/screenshots/setup-guide.jpg` | README screenshot of the Sample Shop onboarding guide. Onboarding still exists | The Help setup guide still opens Dashboard onboarding. Replace the screenshot and preserve the guide. |
| `docs/screenshots/start-review.jpg` | README screenshot of standalone Review creation |  |
| `scripts/migrate-createStaticSession-calls.mjs` | One-off source rewrite helper for migrating Review API calls |  |
| `scripts/project-readiness-qa-fixture.mjs` | Mock responses for the old Readiness card and legacy project screen | Used by both listed QA runners and named by the Readiness spec. Preserve historical run claims. |
| `scripts/review-analysis-ui-qa.mjs` | Browser QA for old Review Activity feature/path tabs | Exercises retired markup. Review analysis harness and current evidence displays still exist. |
| `scripts/review-narrative-qa-fixture.mjs` | Mock data and routes behind historical Review narrative captures | Historical Review docs name this fixture. Preserve their recorded observations. |
| `scripts/source-update-review-qa.mjs` | Browser QA for legacy source-change reminders, re-review and finding-detail navigation | Historical regression runner. Preserve current source-sync, retry and findings tests. |

### Unused starter assets (3)

| Proposed file | Intent | Flag |
|---|---|---|
| `centinel/public/tauri.svg` | Tauri starter logo |  |
| `centinel/public/vite.svg` | Vite starter logo |  |
| `centinel/src/assets/react.svg` | React starter logo |  |

## Verification scope

- Compared static and lazy imports, type-only imports (including inline import types), the Vite bundle, HTML/static asset references, retained tests, and repository documentation references.
- Seven targeted frontend test files passed with 53 tests for routing, contract parity, connector reconciliation, Readiness card, project management, Check flow and onboarding.
- TypeScript was checked both on the existing checkout and with the proposed files hidden in memory. No application files were deleted. No live desktop sign-in, deployment or provider assessment was required for this dependency audit.
