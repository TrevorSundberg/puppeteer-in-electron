import {contextBridge} from "electron";

contextBridge.exposeInMainWorld("fromPreload", "preloaded");
