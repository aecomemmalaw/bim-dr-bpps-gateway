@echo off
rem Calls getcases and filesretrieve for the client sample data (data/client_sample_data).
rem Start the gateway first (npm run start:mock, or npm start). Usage: requests\client-samples.cmd [gateway URL]
rem Responses are saved to requests\out\.
setlocal
set GATEWAY=%~1
if "%GATEWAY%"=="" set GATEWAY=http://localhost:41223
set OUT=%~dp0out
if not exist "%OUT%" mkdir "%OUT%"

call :post getcases "{\"startCaseReplyDate\":\"2026-06-17\",\"endCaseReplyDate\":\"2026-07-14\"}" "getcases.json" || goto :failed
call :post filesretrieve "{\"fileID\":\"4000\"}" "4000 General Building Plan_KIL11290.ifc" || goto :failed
call :post filesretrieve "{\"fileID\":\"4001\"}" "4001 2D Project Boundary.zip" || goto :failed
call :post filesretrieve "{\"fileID\":\"3000\"}" "3000 General Building Plan_KIL11295.ifc" || goto :failed
call :post filesretrieve "{\"fileID\":\"3001\"}" "3001 2D Project Boundary.zip" || goto :failed
echo.
echo All responses saved in %OUT%
exit /b 0

:post
echo POST %GATEWAY%/%~1 %~2
curl.exe -sS --fail-with-body -X POST "%GATEWAY%/%~1" -H "Content-Type: application/json" -d "%~2" -o "%OUT%\%~3" -w "  -> HTTP %%{http_code}, %%{size_download} bytes, saved as %~3\n"
exit /b %errorlevel%

:failed
echo Request failed; see the response file in %OUT%
exit /b 1
