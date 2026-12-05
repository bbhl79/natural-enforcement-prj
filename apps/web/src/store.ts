import { configureStore } from '@reduxjs/toolkit'
import { useDispatch } from 'react-redux'
import { neApi } from './api.js'

export function createAppStore() {
  return configureStore({
    reducer: { [neApi.reducerPath]: neApi.reducer },
    middleware: (getDefault) => getDefault().concat(neApi.middleware),
  })
}

export type AppStore = ReturnType<typeof createAppStore>
export type AppDispatch = AppStore['dispatch']

export function useAppDispatch(): AppDispatch {
  return useDispatch<AppDispatch>()
}

export const store = createAppStore()
