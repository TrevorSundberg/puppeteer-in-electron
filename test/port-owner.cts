/* Another application, which was already listening on the port that we want. */
import {BrowserWindow, app} from "electron";

app.setPath("userData", process.env.PIE_OTHER_USER_DATA ?? "");
app.commandLine.appendSwitch("remote-debugging-port", process.env.PIE_OTHER_PORT ?? "");
void app.whenReady().then(() => new BrowserWindow({show: false}).loadURL("about:blank"));

// Never outlive the test for long, even if it could not stop us.
setTimeout(() => app.exit(0), 40000);
