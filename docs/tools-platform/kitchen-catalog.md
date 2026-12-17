# Kitchen product catalog

Kitchen keeps a copy of Austrian packaged foods in PostgreSQL. Search uses the
copy, because Open Food Facts allows 10 searches a minute and live Billa search
would send one request for each keystroke.

## Source decisions

- Open Food Facts uses the Open Database License. Kitchen may keep a copy only
  if it names the source on both catalog screens. Kitchen refreshes the copy weekly.
- Billa data has no open license. The owner decided to copy it one time and
  accepts the legal risk. Use an honest user agent, request one product per
  second, and exclude non-food categories. Do not add a Billa refresh.
- Spar and Hofer block automatic access. Do not work around a block that a
  site puts in place.
- Lidl Austria does not sell food online, so it has no catalog to copy.

## Refresh recovery

The original estimates were about 25 minutes for an Open Food Facts refresh
and 31 hours of hourly runs for the Billa copy. These are not measured
current runtimes. A deployment or busy response can stop a refresh.
Continue from the last saved next-page position. Remove delisted products
only after the last page of a source.
