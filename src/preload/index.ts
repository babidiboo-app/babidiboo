// Sandboxed preload: exposes window.babi with exactly two functions. No Node, no zod; main
// validates every payload.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_CALL, IPC_EVENT, type IpcEventMessage } from '../shared/ipc/channels'
import type { BabiBridge } from './index.d'

const bridge: BabiBridge = {
  call: (method, payload) => ipcRenderer.invoke(IPC_CALL, { method, payload }),
  on(event, listener) {
    const handler = (_e: IpcRendererEvent, message: IpcEventMessage) => {
      if (message.event === event) listener(message.payload as never)
    }
    ipcRenderer.on(IPC_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(IPC_EVENT, handler)
    }
  }
}

contextBridge.exposeInMainWorld('babi', bridge)
