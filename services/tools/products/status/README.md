# Status

A separate Railway cron service runs one bounded Status pass every 30 minutes
from this directory's `railway.json`. `config.ts` lists the variables.

The 30-minute cadence lets the Tools web service and PostgreSQL sleep between
checks. Do not shorten it without a cost decision. Give the cron service explicit
CPU and RAM limits and a project usage alert.
