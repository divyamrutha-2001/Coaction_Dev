// Which API and Library tab are on screen, so the API Assistant and global search can follow along.
// Kept outside React so a listener that mounts later still gets the current value.
import { useSyncExternalStore } from 'react'

const EVENT = 'workbench:api-view'
let current = null

export function setApiView(view) {
  current = view
  window.dispatchEvent(new CustomEvent(EVENT, { detail: view }))
}

export const getApiView = () => current

function subscribe(callback) {
  window.addEventListener(EVENT, callback)
  return () => window.removeEventListener(EVENT, callback)
}

export const useApiView = () => useSyncExternalStore(subscribe, getApiView)
