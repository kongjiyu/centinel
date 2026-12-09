# FYP Stage 2 manual review protocol

## Participant brief

Complete the source-review task first. Use only a local editor and the supplied Sample Shop files. Record the elapsed time and submit your observations before opening Centinel or reading any earlier evaluation results.

1. Open the provided Sample Shop folder and its attached `requirements.md`.
2. Review REQ-3. Trace the `POST /orders` quantity check in `server.js` through `createOrder` in `src/orders.js`. Determine whether values outside the whole-number range of 1 through 10 can reach persistence through a reachable call path.
3. Cite the exact file and line for each conclusion. State which path you assessed and identify anything you could not verify. If you identify a problem, describe its effect and the requirement it affects.
4. Hand your result to the observer. You will then receive a separate saved Centinel Check for the timed usability task. Open its assigned finding, locate the cited file and line, and explain its impact in your own words.

## Observer record

| Field | Record |
| --- | --- |
| Participant and eligibility | Anonymous ID, repository familiarity, previous exposure to Centinel results, and role. |
| Source-review inputs | Original Sample Shop fixture, repository and document digests, task text, date and local environment. |
| Manual Review timing | Start when the participant has the task and sources. End when the participant submits an evidence-cited verdict. Record elapsed time, interruptions and any assistance. |
| Manual Review scope | Verdict, exact source citations, valid findings, missed in-scope issues, false positives and unchecked coverage. Score this against the previously fixed case expectation after receiving the participant’s response. |
| Centinel comparison | Use a Review on the matching original fixture and requirement. Record time to saved evidence, queue wait where available, usable findings, misses, false positives and unchecked coverage. Keep file- or requirement-level conclusions within the declared scope. |
| ST-04 timing and outcome | Start on the Check page with the saved result identified. Record whether the participant located the correct file and line and explained the impact unaided within 120 seconds. Record the Check ID, elapsed time and any assistance. |

The observer gives the manual source-review participant the fixture, attachment and participant brief. Keep saved Centinel results and the known outcome private until the source-review task has finished. Select an ST-04 result whose finding the participant has not already reviewed. One timed comparison supports reporting both observed timings under these conditions. A general efficiency claim needs an appropriately designed comparison with more observations.
