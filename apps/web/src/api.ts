// RTK Query 手写消费 @ne/contracts（#9 决议：不做 codegen）：
// 路由常量 + 推断类型来自契约包；响应经统一校验封装（lib/validate.ts）——
// 传输层失配在前端即刻暴露。
import {
  createApi,
  fetchBaseQuery,
  type BaseQueryFn,
  type FetchArgs,
  type FetchBaseQueryError,
} from '@reduxjs/toolkit/query/react'
import {
  ADMIN_ROLE_ROUTES,
  AssignableUsersSchema,
  AssignMarkResultSchema,
  AUTH_ROUTES,
  CallerScopesSchema,
  CaseDetailSchema,
  CaseRecordSchema,
  ClueDetailSchema,
  ClueRecordSchema,
  ConversationMessagePageSchema,
  ConversationMessageSchema,
  CreateEnforcementPointResultSchema,
  CurrentUserSchema,
  DeliverableDeletedSchema,
  DeliverableDetailSchema,
  DeliverableSchema,
  DeliverableSummaryListSchema,
  DeliverableVersionDeletedSchema,
  DeliverableVersionListSchema,
  DeliverableVersionSchema,
  DemoActorSchema,
  ENFORCEMENT_POINT_ROUTES,
  EVIDENCE_ROUTES,
  EvidenceRecordDtoSchema,
  evidenceRecordPath,
  HEALTH_ROUTES,
  HealthResultSchema,
  NearbyResultSchema,
  RoleDefinitionSchema,
  RoleListSchema,
  SendConversationMessageResponseSchema,
  SupervisionListSchema,
  SupervisionRecordSchema,
  WORKBENCH_API_ROUTES,
  WorkbenchRecordSummaryPageSchema,
  WorkspaceDetailSchema,
  workbenchCaseApiPath,
  workbenchCaseReassignApiPath,
  workbenchCaseSupervisionsApiPath,
  workbenchClueAcceptApiPath,
  workbenchClueApiPath,
  workbenchClueConvertToCaseApiPath,
  workbenchClueAssignApiPath,
  workbenchClueCloseApiPath,
  workbenchClueReassignApiPath,
  workbenchClueReturnToUnassignedApiPath,
  workbenchClueSupervisionsApiPath,
  workbenchDeliverableApiPath,
  workbenchDeliverableVersionApiPath,
  workbenchDeliverableVersionRestoreApiPath,
  workbenchDeliverableVersionsApiPath,
  workbenchMessageRetryApiPath,
  workbenchMessageStopApiPath,
  workbenchWorkspaceApiPath,
  workbenchWorkspaceDeliverablesApiPath,
  workbenchWorkspaceMessagesApiPath,
  type AcceptClueRequest,
  type AppendSupervisionRequest,
  type AssignableUsers,
  type AssignClueRequest,
  type AssignMarkDto,
  type AssignMarkResult,
  type BotId,
  type CallerScopes,
  type CaseDetail,
  type CaseRecord,
  type CloseClueRequest,
  type ClueDetail,
  type ClueRecord,
  type ConversationMessage,
  type ConversationMessagePage,
  type ConvertClueToCaseRequest,
  type CreateClueRequest,
  type CreateDeliverableRequest,
  type DeleteDeliverableRequest,
  type DeleteDeliverableVersionRequest,
  type CreateEnforcementPointDto,
  type CreateEnforcementPointResult,
  type CreateRoleRequest,
  type CurrentUser,
  type Deliverable,
  type DeliverableDeleted,
  type DeliverableDetail,
  type DeliverableSummary,
  type DeliverableVersion,
  type DeliverableVersionDeleted,
  type DemoActor,
  type EvidenceRecordDto,
  type HealthResult,
  type NearbyQueryDto,
  type NearbyResult,
  type ReassignRequest,
  type RenameDeliverableRequest,
  type RestoreDeliverableVersionRequest,
  type ReturnToUnassignedRequest,
  type RoleDefinition,
  type RoleList,
  type SaveDeliverableVersionRequest,
  type SendConversationMessageRequest,
  type SendConversationMessageResponse,
  type SupervisionRecord,
  type SupervisionTargetType,
  type UpdateRoleRequest,
  type WorkbenchRecordSummaryPage,
  type WorkbenchRecordsQueryParams,
  type WorkspaceDetail,
} from '@ne/contracts'
import { buildEvidenceUploadRequest, type EvidenceUploadInput } from './lib/evidence.js'
import { validated } from './lib/validate.js'
import { accessToken } from './session/memory.js'
import { refreshAccess } from './session/browser-refresh.js'

// 工作台缓存标签（#215）：records 键、单个工作区键与单个成果键分别提供细粒度标签，
// 供多标签 storage 变更按变更键精准失效；动作 mutation 以 WorkbenchRecords 类型标签
// 失效相关工作台查询（不调用 resetApiState）。
const workbenchRecordsTag = { type: 'WorkbenchRecords' as const, id: 'records' as const }
const workbenchWorkspaceTag = (workspaceId: string) => ({
  type: 'WorkbenchRecords' as const,
  id: `workspace:${workspaceId}`,
})
const workbenchDeliverableTag = (deliverableId: string) => ({
  type: 'WorkbenchRecords' as const,
  id: `deliverable:${deliverableId}`,
})

// 运行时同源基准：浏览器走当前源（经 vite preview proxy → http://api:3000）；
// jsdom / Node 26 下 fetchBaseQuery 传相对路径会因 new Request('/...') 报错，
// 故解析为 window.location.origin；容器内真实端到端测试可通过覆盖函数指向 http://web:4173。
let apiBaseUrlOverride: string | undefined
let apiFetch: typeof fetch = fetch

export function setApiBaseUrlOverride(url: string | undefined): void {
  apiBaseUrlOverride = url
}

export function setApiFetch(next: typeof fetch | undefined): void {
  apiFetch = next ?? fetch
}

export function resolveApiBaseUrl(): string {
  if (apiBaseUrlOverride !== undefined) return apiBaseUrlOverride
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin
  }
  return 'http://localhost'
}

const rawBaseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> = (
  args,
  api,
  extraOptions,
) => {
  const token = accessToken()
  const request = typeof args === 'string' ? { url: args } : { ...args }
  const url = request.url
  const anonymous = url === HEALTH_ROUTES.base || url === AUTH_ROUTES.refresh
  if (token && !anonymous) {
    const headers = new Headers()
    const existing = request.headers
    if (existing instanceof Headers) {
      existing.forEach((value, key) => headers.set(key, value))
    } else if (Array.isArray(existing)) {
      for (const [key, value] of existing) {
        if (typeof key === 'string' && typeof value === 'string') headers.set(key, value)
      }
    } else if (existing) {
      for (const [key, value] of Object.entries(existing)) {
        if (value !== undefined) headers.set(key, String(value))
      }
    }
    if (!headers.has('authorization')) headers.set('authorization', `Bearer ${token}`)
    request.headers = Object.fromEntries(headers.entries())
  }
  return fetchBaseQuery({ baseUrl: resolveApiBaseUrl(), fetchFn: apiFetch })(
    request,
    api,
    extraOptions,
  )
}

const dynamicBaseQuery: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> = async (
  args,
  api,
  extraOptions,
) => {
  const result = await rawBaseQuery(args, api, extraOptions)
  const url = typeof args === 'string' ? args : args.url
  if (result.error?.status !== 401) return result
  if (url === HEALTH_ROUTES.base || url === AUTH_ROUTES.refresh) return result
  const renewed = await refreshAccess(apiFetch)
  if (!renewed.ok) return result
  return rawBaseQuery(args, api, extraOptions)
}

export const neApi = createApi({
  reducerPath: 'neApi',
  baseQuery: dynamicBaseQuery,
  tagTypes: ['Points', 'Evidence', 'Roles', 'WorkbenchActor', 'WorkbenchRecords'],
  endpoints: (b) => ({
    health: b.query<HealthResult, void>({
      query: () => HEALTH_ROUTES.base,
      transformResponse: validated(HealthResultSchema),
    }),

    currentUser: b.query<CurrentUser, void>({
      query: () => AUTH_ROUTES.me,
      transformResponse: validated(CurrentUserSchema),
    }),

    callerScopes: b.query<CallerScopes, void>({
      query: () => AUTH_ROUTES.scopes,
      transformResponse: validated(CallerScopesSchema),
    }),

    nearby: b.query<NearbyResult, NearbyQueryDto>({
      query: (p) => ({ url: ENFORCEMENT_POINT_ROUTES.nearby, params: p }),
      transformResponse: validated(NearbyResultSchema),
      providesTags: ['Points'],
    }),

    createPoint: b.mutation<CreateEnforcementPointResult, CreateEnforcementPointDto>({
      query: (body) => ({ url: ENFORCEMENT_POINT_ROUTES.base, method: 'POST', body }),
      transformResponse: validated(CreateEnforcementPointResultSchema),
      invalidatesTags: ['Points'], // 建点后 nearby 自动重查（PostGIS 实时可见）
    }),

    // 同源证据上传（原始字节 → 后台 worker 处理）；文件名经契约 helper 编码
    uploadEvidence: b.mutation<EvidenceRecordDto, EvidenceUploadInput>({
      query: (input) => buildEvidenceUploadRequest(input),
      transformResponse: validated(EvidenceRecordDtoSchema),
      invalidatesTags: ['Evidence'],
    }),

    // 同源读取处理状态（pending → ready/failed）；浏览器不接触内部存储地址
    getEvidence: b.query<EvidenceRecordDto, string>({
      query: (id) => evidenceRecordPath(id),
      transformResponse: validated(EvidenceRecordDtoSchema),
      providesTags: (_result, _error, id) => [{ type: 'Evidence', id }],
    }),

    roles: b.query<RoleList, void>({
      query: () => ADMIN_ROLE_ROUTES.base,
      transformResponse: validated(RoleListSchema),
      providesTags: ['Roles'],
    }),

    createRole: b.mutation<RoleDefinition, CreateRoleRequest>({
      query: (body) => ({ url: ADMIN_ROLE_ROUTES.base, method: 'POST', body }),
      transformResponse: validated(RoleDefinitionSchema),
      invalidatesTags: ['Roles'],
    }),

    updateRole: b.mutation<RoleDefinition, { code: string; body: UpdateRoleRequest }>({
      query: ({ code, body }) => ({
        url: ADMIN_ROLE_ROUTES.one.replace(':code', encodeURIComponent(code)),
        method: 'PATCH',
        body,
      }),
      transformResponse: validated(RoleDefinitionSchema),
      invalidatesTags: ['Roles'],
    }),

    disableRole: b.mutation<RoleDefinition, string>({
      query: (code) => ({
        url: ADMIN_ROLE_ROUTES.disable.replace(':code', encodeURIComponent(code)),
        method: 'POST',
      }),
      transformResponse: validated(RoleDefinitionSchema),
      invalidatesTags: ['Roles'],
    }),

    enableRole: b.mutation<RoleDefinition, string>({
      query: (code) => ({
        url: ADMIN_ROLE_ROUTES.enable.replace(':code', encodeURIComponent(code)),
        method: 'POST',
      }),
      transformResponse: validated(RoleDefinitionSchema),
      invalidatesTags: ['Roles'],
    }),

    // 改标记（#177，规格 §22）：附近点位行上的 point-mark 控件
    assignPointMark: b.mutation<AssignMarkResult, { id: number; body: AssignMarkDto }>({
      query: ({ id, body }) => ({
        url: ENFORCEMENT_POINT_ROUTES.mark.replace(':id', encodeURIComponent(String(id))),
        method: 'POST',
        body,
      }),
      transformResponse: validated(AssignMarkResultSchema),
      invalidatesTags: ['Points'],
    }),

    // 证据面板上的 evidence-mark 控件
    assignEvidenceMark: b.mutation<AssignMarkResult, { id: string; body: AssignMarkDto }>({
      query: ({ id, body }) => ({
        url: EVIDENCE_ROUTES.mark.replace(':id', encodeURIComponent(id)),
        method: 'POST',
        body,
      }),
      transformResponse: validated(AssignMarkResultSchema),
      invalidatesTags: ['Evidence'],
    }),

    // 工作台（#199）：演示 fetch 只接管 /api/workbench/*；身份缺省/非法由服务边界回退主管。
    getWorkbenchActor: b.query<DemoActor, void>({
      query: () => WORKBENCH_API_ROUTES.actor,
      transformResponse: validated(DemoActorSchema),
      providesTags: ['WorkbenchActor'],
    }),

    getWorkbenchRecords: b.query<WorkbenchRecordSummaryPage, WorkbenchRecordsQueryParams | void>({
      query: (params) => ({ url: WORKBENCH_API_ROUTES.records, params: params ?? undefined }),
      transformResponse: validated(WorkbenchRecordSummaryPageSchema),
      providesTags: () => [workbenchRecordsTag],
    }),

    // 工作台（#202）：线索详情、承办人目录、模拟接收、分派、退回未分派。
    // 复用已有 WorkbenchRecords / WorkbenchActor 标签，保证演示身份切换与动作后仅失效工作台缓存。
    getWorkbenchAssignableUsers: b.query<AssignableUsers, void>({
      query: () => WORKBENCH_API_ROUTES.assignableUsers,
      transformResponse: validated(AssignableUsersSchema),
      providesTags: ['WorkbenchActor', workbenchRecordsTag],
    }),

    getWorkbenchClue: b.query<ClueDetail, string>({
      query: (clueId) => workbenchClueApiPath(clueId),
      transformResponse: validated(ClueDetailSchema),
      providesTags: () => [workbenchRecordsTag],
    }),

    createWorkbenchClue: b.mutation<ClueRecord, CreateClueRequest>({
      query: (body) => ({ url: WORKBENCH_API_ROUTES.clues, method: 'POST', body }),
      transformResponse: validated(ClueRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    assignWorkbenchClue: b.mutation<ClueRecord, { clueId: string; body: AssignClueRequest }>({
      query: ({ clueId, body }) => ({
        url: workbenchClueAssignApiPath(clueId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(ClueRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    returnWorkbenchClueToUnassigned: b.mutation<
      ClueRecord,
      { clueId: string; body: ReturnToUnassignedRequest }
    >({
      query: ({ clueId, body }) => ({
        url: workbenchClueReturnToUnassignedApiPath(clueId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(ClueRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    // 工作台（#211）：线索结案。复用 WorkbenchRecords 标签，成功后刷新列表/详情/工作区。
    closeWorkbenchClue: b.mutation<ClueRecord, { clueId: string; body: CloseClueRequest }>({
      query: ({ clueId, body }) => ({
        url: workbenchClueCloseApiPath(clueId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(ClueRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    // 工作台（#210）：转派线索/案件与督办记录查询/追加。复用 WorkbenchRecords 标签。
    reassignWorkbenchClue: b.mutation<ClueRecord, { clueId: string; body: ReassignRequest }>({
      query: ({ clueId, body }) => ({
        url: workbenchClueReassignApiPath(clueId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(ClueRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    reassignWorkbenchCase: b.mutation<CaseRecord, { caseId: string; body: ReassignRequest }>({
      query: ({ caseId, body }) => ({
        url: workbenchCaseReassignApiPath(caseId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(CaseRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    getWorkbenchSupervisions: b.query<
      SupervisionRecord[],
      { targetType: SupervisionTargetType; targetId: string }
    >({
      query: ({ targetType, targetId }) =>
        targetType === 'clue'
          ? workbenchClueSupervisionsApiPath(targetId)
          : workbenchCaseSupervisionsApiPath(targetId),
      transformResponse: validated(SupervisionListSchema),
      providesTags: () => [workbenchRecordsTag],
    }),

    appendWorkbenchSupervision: b.mutation<
      SupervisionRecord,
      { targetType: SupervisionTargetType; targetId: string; body: AppendSupervisionRequest }
    >({
      query: ({ targetType, targetId, body }) => ({
        url:
          targetType === 'clue'
            ? workbenchClueSupervisionsApiPath(targetId)
            : workbenchCaseSupervisionsApiPath(targetId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(SupervisionRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    // 工作台（#203）：受理线索、工作区三栏骨架与案件详情。复用 WorkbenchRecords 标签。
    acceptWorkbenchClue: b.mutation<ClueRecord, { clueId: string; body: AcceptClueRequest }>({
      query: ({ clueId, body }) => ({
        url: workbenchClueAcceptApiPath(clueId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(ClueRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    // 工作台（#212）：确认转案——同一工作区创建唯一 CaseRecord，响应为 CaseRecord（幂等）。复用 WorkbenchRecords 标签。
    convertWorkbenchClueToCase: b.mutation<
      CaseRecord,
      { clueId: string; body: ConvertClueToCaseRequest }
    >({
      query: ({ clueId, body }) => ({
        url: workbenchClueConvertToCaseApiPath(clueId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(CaseRecordSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    getWorkbenchCase: b.query<CaseDetail, string>({
      query: (caseId) => workbenchCaseApiPath(caseId),
      transformResponse: validated(CaseDetailSchema),
      providesTags: () => [workbenchRecordsTag],
    }),

    getWorkbenchWorkspace: b.query<WorkspaceDetail, string>({
      query: (workspaceId) => workbenchWorkspaceApiPath(workspaceId),
      transformResponse: validated(WorkspaceDetailSchema),
      providesTags: (_result, _error, workspaceId) => [
        workbenchRecordsTag,
        workbenchWorkspaceTag(workspaceId),
      ],
    }),

    // 工作台（#204）：独立对话消息收发/分页/停止/重试。流式切片经订阅事件同步缓存。
    getWorkbenchMessages: b.query<
      ConversationMessagePage,
      { workspaceId: string; botId: BotId; before?: string; limit?: number }
    >({
      query: ({ workspaceId, botId, before, limit }) => ({
        url: workbenchWorkspaceMessagesApiPath(workspaceId, botId),
        params: {
          ...(before !== undefined ? { before } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
      }),
      transformResponse: validated(ConversationMessagePageSchema),
      providesTags: (_result, _error, { workspaceId }) => [workbenchWorkspaceTag(workspaceId)],
    }),

    sendWorkbenchMessage: b.mutation<
      SendConversationMessageResponse,
      { workspaceId: string; botId: BotId; body: SendConversationMessageRequest }
    >({
      query: ({ workspaceId, botId, body }) => ({
        url: workbenchWorkspaceMessagesApiPath(workspaceId, botId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(SendConversationMessageResponseSchema),
    }),

    stopWorkbenchMessage: b.mutation<ConversationMessage, string>({
      query: (messageId) => ({
        url: workbenchMessageStopApiPath(messageId),
        method: 'POST',
      }),
      transformResponse: validated(ConversationMessageSchema),
    }),

    retryWorkbenchMessage: b.mutation<ConversationMessage, string>({
      query: (messageId) => ({
        url: workbenchMessageRetryApiPath(messageId),
        method: 'POST',
      }),
      transformResponse: validated(ConversationMessageSchema),
    }),

    // 工作台（#206）：成果列表/新建、读取/重命名、版本列表/保存。复用 WorkbenchRecords 标签。
    getWorkbenchWorkspaceDeliverables: b.query<DeliverableSummary[], string>({
      query: (workspaceId) => workbenchWorkspaceDeliverablesApiPath(workspaceId),
      transformResponse: validated(DeliverableSummaryListSchema),
      providesTags: (_result, _error, workspaceId) => [workbenchWorkspaceTag(workspaceId)],
    }),

    createWorkbenchDeliverable: b.mutation<
      Deliverable,
      { workspaceId: string; body: CreateDeliverableRequest }
    >({
      query: ({ workspaceId, body }) => ({
        url: workbenchWorkspaceDeliverablesApiPath(workspaceId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(DeliverableSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    getWorkbenchDeliverable: b.query<DeliverableDetail, string>({
      query: (deliverableId) => workbenchDeliverableApiPath(deliverableId),
      transformResponse: validated(DeliverableDetailSchema),
      providesTags: (result, _error, deliverableId) =>
        result !== undefined
          ? [workbenchDeliverableTag(deliverableId), workbenchWorkspaceTag(result.workspaceId)]
          : [workbenchDeliverableTag(deliverableId)],
    }),

    renameWorkbenchDeliverable: b.mutation<
      Deliverable,
      { deliverableId: string; body: RenameDeliverableRequest }
    >({
      query: ({ deliverableId, body }) => ({
        url: workbenchDeliverableApiPath(deliverableId),
        method: 'PATCH',
        body,
      }),
      transformResponse: validated(DeliverableSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    getWorkbenchDeliverableVersions: b.query<DeliverableVersion[], string>({
      query: (deliverableId) => workbenchDeliverableVersionsApiPath(deliverableId),
      transformResponse: validated(DeliverableVersionListSchema),
      providesTags: (result, _error, deliverableId) => {
        const workspaceId = result?.[0]?.workspaceId
        return workspaceId !== undefined
          ? [workbenchDeliverableTag(deliverableId), workbenchWorkspaceTag(workspaceId)]
          : [workbenchDeliverableTag(deliverableId)]
      },
    }),

    saveWorkbenchDeliverableVersion: b.mutation<
      DeliverableVersion,
      { deliverableId: string; body: SaveDeliverableVersionRequest }
    >({
      query: ({ deliverableId, body }) => ({
        url: workbenchDeliverableVersionsApiPath(deliverableId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(DeliverableVersionSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    // 工作台（#208）：单版本读取/删除、追加式恢复、删除手动空白成果。复用 WorkbenchRecords 标签。
    getWorkbenchDeliverableVersion: b.query<
      DeliverableVersion,
      { deliverableId: string; versionId: string }
    >({
      query: ({ deliverableId, versionId }) =>
        workbenchDeliverableVersionApiPath(deliverableId, versionId),
      transformResponse: validated(DeliverableVersionSchema),
      providesTags: (result, _error, { deliverableId }) =>
        result !== undefined
          ? [workbenchDeliverableTag(deliverableId), workbenchWorkspaceTag(result.workspaceId)]
          : [workbenchDeliverableTag(deliverableId)],
    }),

    restoreWorkbenchDeliverableVersion: b.mutation<
      DeliverableVersion,
      { deliverableId: string; versionId: string; body: RestoreDeliverableVersionRequest }
    >({
      query: ({ deliverableId, versionId, body }) => ({
        url: workbenchDeliverableVersionRestoreApiPath(deliverableId, versionId),
        method: 'POST',
        body,
      }),
      transformResponse: validated(DeliverableVersionSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    deleteWorkbenchDeliverableVersion: b.mutation<
      DeliverableVersionDeleted,
      { deliverableId: string; versionId: string; body: DeleteDeliverableVersionRequest }
    >({
      query: ({ deliverableId, versionId, body }) => ({
        url: workbenchDeliverableVersionApiPath(deliverableId, versionId),
        method: 'DELETE',
        body,
      }),
      transformResponse: validated(DeliverableVersionDeletedSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),

    deleteWorkbenchDeliverable: b.mutation<
      DeliverableDeleted,
      { deliverableId: string; body: DeleteDeliverableRequest }
    >({
      query: ({ deliverableId, body }) => ({
        url: workbenchDeliverableApiPath(deliverableId),
        method: 'DELETE',
        body,
      }),
      transformResponse: validated(DeliverableDeletedSchema),
      invalidatesTags: ['WorkbenchRecords'],
    }),
  }),
})

export const {
  useHealthQuery,
  useCurrentUserQuery,
  useCallerScopesQuery,
  useNearbyQuery,
  useCreatePointMutation,
  useUploadEvidenceMutation,
  useGetEvidenceQuery,
  useRolesQuery,
  useCreateRoleMutation,
  useUpdateRoleMutation,
  useDisableRoleMutation,
  useEnableRoleMutation,
  useAssignPointMarkMutation,
  useAssignEvidenceMarkMutation,
  useGetWorkbenchActorQuery,
  useGetWorkbenchRecordsQuery,
  useGetWorkbenchAssignableUsersQuery,
  useGetWorkbenchClueQuery,
  useLazyGetWorkbenchClueQuery,
  useCreateWorkbenchClueMutation,
  useAssignWorkbenchClueMutation,
  useReturnWorkbenchClueToUnassignedMutation,
  useCloseWorkbenchClueMutation,
  useReassignWorkbenchClueMutation,
  useReassignWorkbenchCaseMutation,
  useGetWorkbenchSupervisionsQuery,
  useAppendWorkbenchSupervisionMutation,
  useAcceptWorkbenchClueMutation,
  useConvertWorkbenchClueToCaseMutation,
  useGetWorkbenchCaseQuery,
  useLazyGetWorkbenchCaseQuery,
  useGetWorkbenchWorkspaceQuery,
  useGetWorkbenchMessagesQuery,
  useLazyGetWorkbenchMessagesQuery,
  useSendWorkbenchMessageMutation,
  useStopWorkbenchMessageMutation,
  useRetryWorkbenchMessageMutation,
  useGetWorkbenchWorkspaceDeliverablesQuery,
  useLazyGetWorkbenchWorkspaceDeliverablesQuery,
  useCreateWorkbenchDeliverableMutation,
  useGetWorkbenchDeliverableQuery,
  useLazyGetWorkbenchDeliverableQuery,
  useRenameWorkbenchDeliverableMutation,
  useGetWorkbenchDeliverableVersionsQuery,
  useSaveWorkbenchDeliverableVersionMutation,
  useGetWorkbenchDeliverableVersionQuery,
  useRestoreWorkbenchDeliverableVersionMutation,
  useDeleteWorkbenchDeliverableVersionMutation,
  useDeleteWorkbenchDeliverableMutation,
} = neApi
