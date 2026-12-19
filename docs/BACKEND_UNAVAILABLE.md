# When the backend is unavailable

Historical data and alerts are served by the optional backend ([aggr-server](https://github.com/Tucsky/aggr-server)). AGGR works without it: live trades come straight from the exchanges. When the backend can't be reached, the features that need it are turned off and the app tells you.

## What you see

**The backend goes down (or is down at startup).** A notice stays on screen until dismissed. Dismissing it keeps it hidden until the status changes again.

![Notice: historical data and alerts are temporarily unavailable](images/backend-unavailable/01-unavailable-notice.png)

**Opening the search dialog re-checks the backend.** If the answer takes a moment (an unreachable backend can hang rather than refuse the connection), the "With historical data" filter is disabled and shows a pending state.

![Search filter while checking](images/backend-unavailable/02-search-checking.png)

**Once the check fails**, the filter stays disabled, with the reason below it. A saved "With historical data" preference is ignored in the meantime, so it can't hide every market.

![Search filter while unavailable](images/backend-unavailable/03-search-unavailable.png)

**The backend comes back.** A notice confirms it. The chart fetches the missing history and draws alerts again without a reload, and keeps its zoom and price scale.

![Notice: historical data and alerts are available again](images/backend-unavailable/04-back-available.png)

![Search filter available again](images/backend-unavailable/05-search-available.png)

## Also disabled while unavailable

- Alerts: the chart context menu section is hidden, click-to-create is ignored, and the alerts toggle in settings is disabled.
- Historical fetches on the chart.

## How the status is detected

| When | What happens |
|--|--|
| App start | the backend is probed before loading the list of markets with history |
| Search dialog opens | re-check |
| While unavailable | re-check every 30 seconds |
| While available | two network-level request failures in a row (within 60 s) trigger a check. Errors the backend answers with (for example a 500) don't count: the backend is up. |

A check is a request to the backend's base URL with a 3 second timeout. Any HTTP answer means it is up.
