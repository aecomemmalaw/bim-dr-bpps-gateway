# bim-dr-bpps-gateway

Local proxy that signs a request the same way as `HomeController.txt`, then forwards the method, path, and body to the configured target.

Each endpoint has its own API ID and secret. The gateway adds `API_ID`, `API_TIME` and `API_HC`. `API_TIME` is unix time in seconds, matched to the remote server's clock. `API_HC` is the lowercase hex SHA-256 of `API_ID + secret + API_TIME`.

## Configuration

`config.json`:

```json
{
  "targetDomain": "https://bpps-dev.landsd.hksarg/api/gbdr_api/v1/",
  "port": 41223,
  "timeOffsetSeconds": "auto",
  "requestTimeoutMs": 120000,
  "apis": {
    "getcases": { "apiId": "API-GBDR0001", "secretEnv": "BPPS_API_SECRET" },
    "updatecases": { "apiId": "API-GBDR0002", "secretEnv": "BPPS_API_SECRET" },
    "filesretrieve": { "apiId": "API-GBDR0003", "secretEnv": "BPPS_API_SECRET" }
  }
}
```

- `targetDomain` is the target root. The gateway appends the endpoint path to it.
- `port` is the port this app listens on.
- `apis` maps each endpoint path to its API ID and the environment variable that holds its secret. Only these paths are forwarded. Any other path returns `404`. If two APIs share a secret, point them at the same variable.
- `timeOffsetSeconds` is `"auto"` or a whole number of seconds. With `"auto"`, the gateway reads the remote server's `Date` header at startup and on every response, and signs with the server's time. The remote server rejects a timestamp older than 30 seconds, so a wrong clock on this machine causes `Invalid timestamp`. A number turns this off and adds that many seconds to this machine's clock instead.
- `requestTimeoutMs` is how long this gateway waits for the remote response. `120000` is two minutes. `0` waits without a limit.

All three APIs use the same secret. Set it in the Windows user environment variable `BPPS_API_SECRET`, then open a new terminal so the process can see it:

```powershell
[System.Environment]::SetEnvironmentVariable('BPPS_API_SECRET', 'your-secret', 'User')
```

The app does not start if it is missing.

## Run

On a machine where Node.js 22.15 or later is installed:

```powershell
npm install
npm start
```

At startup the console shows the endpoints and the clock difference with the remote server, for example `server clock: this machine is 1467s ahead of bpps-dev.landsd.hksarg; offset -1467s applied`.

### Deployment zips

`npm run pack` builds `dist/<name>-<version>-deploy.zip` with all mock data. `npm run pack:client` builds `dist/<name>-<version>-client.zip`, whose `data/` holds only `client_sample_data`, so mock mode serves just the client cases (1594 and 1735). Both are also built by GitHub Actions on every push to `main` and `dev` (Actions > Build > the run > Artifacts). On the server, unzip one, then run `npm install` and `npm run mock:prepare`.

### Check the server first

```powershell
npm run check:connectivity            # proxy mode
npm run check:connectivity -- --mock  # mock mode (also when GATEWAY_MOCK=true or mock.enabled)
```

It prints `OK`, `WARN` or `FAIL` for each thing the gateway relies on, and exits with 1 when any check fails:

- `config.json` settings, with the same rules the gateway applies at startup.
- Each secret variable named in `apis` (only its length is shown), and which `GATEWAY_*`, `NODE_EXTRA_CA_CERTS` and proxy variables are set.
- The `logs` folder is writable, and the port is free. A port in use is a warning, because the gateway may already be running.
- Proxy mode: the target host resolves, answers over HTTP(S) with the system certificates, and how far its clock is from this machine.
- Mock mode: `data/mock/cases.json` and `files.json` load and every mapped file exists, and `tar.exe` is there for `npm run mock:prepare`.

It sends no signed request, so a wrong secret only shows up on the first real call.

## Docker

Use this when the server allows Docker only. `npm ci` runs inside the image build.

From the `nodejs-home` folder:

```powershell
docker build -t bim-dr-bpps-gateway .
docker run -d --name bim-dr-bpps-gateway -p 41223:41223 -e BPPS_API_SECRET=your-secret bim-dr-bpps-gateway
```

The published port (`41223:41223`) must match `port` in `config.json`. Pass the secret with `-e`. Do not put it in the image.

## Call the gateway

```http
POST http://localhost:41223/getcases
Content-Type: application/json

{"startCaseReplyDate":"2026-04-07","endCaseReplyDate":"2026-04-08"}
```

That call is forwarded to `https://bpps-dev.landsd.hksarg/api/gbdr_api/v1/getcases` with the same body, signed with `API-GBDR0001`. `/updatecases` and `/filesretrieve` work the same way with their own API IDs. The caller does not send `API_ID`. If it does, the gateway replaces it.

If the target cannot be reached, the gateway returns `502`. Each call is written to `logs/traffic.log`, including `serverClockSkewSeconds` and the `timeOffsetSecondsUsed` for signing.

## Logs

The gateway writes each log line to the console and to `logs/gateway-YYYY-MM-DD.log`, so a gateway started without a console, such as at server boot, still leaves a record:

```
2026-11-15T19:42:36.908Z INFO    MOCK mode on http://localhost:41223: responses come from data/mock, nothing is forwarded to ...
2026-11-15T19:42:40.629Z INFO    #1 [mock] [run=f76898fa-... job=1] POST /getcases body={"startCaseReplyDate":"2026-06-01T00:00:00+08:00",...} -> 200 application/json 7.9 KB 4 ms response=[{"caseid":"1594",…
2026-11-15T19:42:41.960Z INFO    #2 [mock] [run=f76898fa-... job=2] POST /filesretrieve body={"fileID":159401} -> 200 application/octet-stream 251.3 MB 963 ms
2026-11-15T19:43:02.114Z WARNING #9 [mock] POST /filesretrieve body={"fileID":1} -> 404 application/json 48 B 1 ms response={"status":"404","message":"File ID 1 not found"}
2026-11-15T19:44:10.002Z ERROR   port 41223 is already in use: another gateway is running, or change "port" in config.json
```

| Level | When |
| --- | --- |
| `INFO` | Startup, and calls answered below 400 |
| `WARNING` | Calls answered with 4xx; server clock calibration failed |
| `ERROR` | Calls answered with 5xx (e.g. `502` BPPS unreachable); a caller that gave up before the answer finished; the gateway could not start or stopped unexpectedly |

Each request line has a request number. It also has the caller's run and job IDs, which the integration program sends as `x-correlation-id` and `x-job-id`; those are not sent on to BPPS. Then come the method and path, the request body, the status, the response type and size, the time taken, and the start of a JSON or text response. File downloads show only their size. Bodies are cut at `trace.maxBodyChars` characters (default 500). `/docs` is not logged, and the signing headers are never written.

`config.json`:

```json
"log": { "level": "info", "retentionDays": 30 },
"trace": { "enabled": true, "maxBodyChars": 500 }
```

- `log.level` is the minimum level written: `info`, `warning` or `error`. `GATEWAY_LOG_LEVEL` overrides it.
- Daily files older than `log.retentionDays` are removed when the gateway starts.
- `"trace": { "enabled": false }`, or `GATEWAY_TRACE=false`, turns off the request lines.

When a call fails with `502`, or the gateway fails to start or stops unexpectedly, the ERROR line is followed by the stack and its causes, for example each address tried for `ECONNREFUSED`. Passwords, secrets, tokens and `API_HC` in it are masked. Expected refusals such as `404` stay one line.

`logs/traffic.log` still has the full details of each call, including the signed curl command, which is no longer printed on the console.

## Mock mode

For local development without BPPS. The gateway answers `/getcases`, `/filesretrieve` and `/updatecases` itself from `data/mock`, on the same port and paths. Nothing is signed or forwarded, and `BPPS_API_SECRET` is not needed.

```powershell
npm run mock:prepare   # after adding or changing sample data; rebuilds data/mock/cases.json and files.json
npm run start:mock     # or set "mock": { "enabled": true } in config.json, or GATEWAY_MOCK=true
```

### Adding mock data

Copy a sample into `data/`, as a ZIP or an unzipped folder, then run `npm run mock:prepare` and restart the gateway. A sample has the same layout as `20261002_Sample Data.zip`. One ZIP or folder can hold several cases:

```
<any>/bpps.gbdr.interface.prototype.<lot>.json          case details: one getcases record
<any>/BPPS/<BD ref folder>/<stage>/<sub folder>/<files>   the case's files
```

For each `bpps.gbdr.interface.prototype.*.json` the script:
- adds the record to `cases.json` with an `attachment` list. Each `.ifc` file becomes an IFC attachment. Each folder of loose shapefile parts (`.shp`, `.shx`, `.dbf`, `.prj`, `.cpg`, ...) becomes one boundary ZIP named after the `.shp`, for example `2D Project Boundary.zip`. Any other file is attached as is. The other fields of the JSON are kept unchanged.
- numbers the files `<caseid>01`, `<caseid>02`, and so on. IFC files come first, then the boundary, then other files. The numbers stay the same on every run.
- stops with a message if two samples have the same `caseid`, or if a file is missing.

ZIP samples are extracted once to `data/mock/samples/<zip name>/`. Delete that folder to extract a changed ZIP again. `data/mock/files` holds the built boundary ZIPs and is rebuilt on every run. ZIPs without a prototype JSON are skipped, and `data/sample_ifc` is not scanned for cases.

IFC files over 100MB are committed as a ZIP holding just that IFC (`<name>.zip` next to where `<name>.ifc` belongs), because GitHub refuses larger files. `npm run mock:prepare` extracts each one in place when the `.ifc` is missing, so run it once after cloning. The extracted `.ifc` files are git-ignored. Folders already in `data/mock/samples` are used even when their sample ZIP is not in `data/`.

Hand-made cases go in `data/mock/cases.extra.json`: `cases` holds the records and `files` maps each `fileID` to a file under `data/`. Use it for cases the samples don't cover, like 1802 and 1803 below. Don't edit `cases.json` or `files.json` by hand, because the next run overwrites them.

### Responses

- `data/mock/cases.json` is the `/getcases` response. `/getcases` returns the cases whose `replydate` falls in the request's window, both ends included, using Hong Kong dates. The window can be dates (`2026-06-01`) or ISO timestamps (`2026-06-01T00:00:00+08:00`). `caseID` narrows it to one case.
- `data/mock/files.json` maps each `fileID` to a file under `data/`. `/filesretrieve` returns it as `application/octet-stream` under the attachment's `filename`. An unknown `fileID` returns `404`.
- `/updatecases` returns `200` and stores nothing.
- Every mock call is written to `logs/traffic.log` with `"mock": true`.

| caseid | deptrefno | replydate | Attachments | Use |
| --- | --- | --- | --- | --- |
| 1735 | 2/4088/22/(DPU) | 17/06/2026 | KIL11290 IFC (492 MB), boundary ZIP | Sample case KIL11290 |
| 1594 | 2/4015/25 | 14/07/2026 | KIL11295 IFC (263 MB), boundary ZIP | Sample case KIL11295 |
| 1802 | 2/4015/25 | 05/08/2026 | 2 IFC (25 MB each), boundary ZIP | Mock resubmission: newer case of the same BD reference, two IFC files |
| 1803 | 2/4099/26 | 20/08/2026 | IFC, boundary ZIP without `.dbf` | Mock validation failure |
| 1901 | 2/4100/26 | 21/08/2026 | IFC, boundary ZIP | Exception set: normal Completed case |
| 1902 | A/B/C 12:3*? | 22/08/2026 | IFC, boundary ZIP | Exception set: `/` and illegal characters in the BD reference (folder name) |
| 1903 | 2/4101/26 | 23/08/2026 | IFC, boundary ZIP | Exception set: `casestat` In Progress, so the worker aborts the download (older than 1904, same BD reference) |
| 1904 | 2/4101/26 | 24/08/2026 | IFC, boundary ZIP | Exception set: `casestat` Rejected |
| 1905 | 2/4102/26 | 25/08/2026 | IFC, boundary ZIP | Exception set: `casestat` `completed` in lower case, still accepted |
| 1906 | 2/4103/26 | 26/08/2026 | IFC, boundary ZIP | Exception set: `casestat` empty |
| 1907 | 2/4104/26 | 27/08/2026 | IFC, boundary ZIP | Exception set: `casestat` missing |
| 1908 | 2/4105/26 | 28/08/2026 | IFC, plus attachment 2484 with `null` filename and type | Exception set: `/filesretrieve` for 2484 returns `404 (attachment has no filename)` |
| 1909 | 2/4106/26 | 29/08/2026 | `"attachment": null` | Exception set: case without attachments |

1901-1909 are the exception set for the integration program (all in `cases.extra.json`; the window `2026-06-01` to `2026-09-01` returns them). 1735 and 1594 come from `20261002_Sample Data.zip`. 1802 and 1803 come from `cases.extra.json`; they are made up and say "MOCK" in `loct`. 1802 reuses the KIL11295 boundary ZIP and the `data/sample_ifc` files. 1803 uses `data/mock/extra-files/INVALID no dbf - 2D Project Boundary.zip`.

Point the integration program at the gateway with `BPPS2_GATEWAY_BASE_URL=http://localhost:41223`.

## Swagger

Open `http://localhost:41223/docs/`. Each endpoint is listed with its API ID. `/docs` stays on this app and is not forwarded.
