import { capeApi } from './cape'
import { mockApi } from './mock'
import type { YamaApi } from './types'

export const api: YamaApi = import.meta.env.VITE_YAMA_API === 'cape' ? capeApi : mockApi
export * from './types'
