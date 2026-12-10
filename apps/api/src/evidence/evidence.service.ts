import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import {
  CATEGORIES,
  CLEARANCES,
  DATA_SCOPES,
  decodeOriginalName,
  EVIDENCE_CONTENT_TYPE,
  EvidenceUploadHeadersSchema,
  MARK_HEADER,
  evidenceContentPath,
  MAX_EVIDENCE_BYTES,
  ORG_ID_HEADER,
  ORIGINAL_NAME_HEADER,
  parseMarkHeader,
  PERMISSIONS,
  POINT_ID_HEADER,
  PointIdHeaderSchema,
  SCOPE_ID_HEADER,
  SCOPE_KIND_HEADER,
  type AssignMarkDto,
  type AssignMarkResult,
  type Category,
  type Clearance,
  type DataScope,
  type EvidenceRecordDto,
  type PermissionId,
  type SecurityMark,
} from '@ne/contracts'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import {
  decideJointAllowance,
  decideMarkAssignment,
  decidePointAllowance,
  type AllowanceAffiliation,
  type AllowanceReason,
  type AllowanceRequirement,
  type AllowanceRole,
} from '../enforcement-point/allowance.js'
import {
  EnforcementPointRepo,
  type PointAffiliationRow,
} from '../enforcement-point/enforcement-point.repo.js'
import { EvidenceRepo, type EvidenceRecordRow } from './evidence.repo.js'
import { EvidenceQueueService } from '../queue/evidence-queue.service.js'
import { EVIDENCE_PROCESSING_FAILED_MESSAGE } from '../queue/evidence-queue.constants.js'
import { StorageService } from '../storage/storage.service.js'
import { buildEvidenceObjectKey } from '../storage/keys.js'

interface UploadInput {
  readonly originalName: string | undefined
  readonly pointId: string | undefined
  readonly scopeKind: string | undefined
  readonly scopeId: string | undefined
  readonly orgId: string | undefined
  readonly mark: string | undefined
  readonly contentType: string | undefined
  readonly body: unknown
}

interface ValidationIssue {
  readonly path: string
  readonly code: string
  readonly message: string
}

/** 这次建立要满足的要求；挂接点位时在它后面再加一项 point:read。 */
interface Placement {
  organizationId: string
  affiliation: AllowanceAffiliation
  parents: Map<string, string | null>
  taskforceMembershipId: string | null
  requirements: AllowanceRequirement[]
}

@Injectable()
export class EvidenceService {
  private readonly logger = new Logger(EvidenceService.name)

  constructor(
    private readonly repo: EvidenceRepo,
    private readonly points: EnforcementPointRepo,
    private readonly storage: StorageService,
    private readonly queue: EvidenceQueueService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  /**
   * 同源上传：原始字节 → 对象存储 → 记录 pending → 入队。
   * 文件名只落展示字段；对象键只由服务端生成的 id 构成。
   * 创建人只取当前会话。作用域只用请求头里点名的那一条归属。
   */
  async upload(userId: string, input: UploadInput): Promise<EvidenceRecordDto> {
    if (!isOctetStream(input.contentType)) {
      throw new UnsupportedMediaTypeException(`证据上传必须使用 ${EVIDENCE_CONTENT_TYPE}`)
    }

    const name = decodeOriginalName(input.originalName)
    if (!name.ok) {
      throw validationError(name.message, [
        { path: ORIGINAL_NAME_HEADER, code: name.reason, message: name.message },
      ])
    }

    const scope = EvidenceUploadHeadersSchema.safeParse({
      [ORIGINAL_NAME_HEADER]: encodeURIComponent(name.name),
      ...(input.pointId === undefined ? {} : { [POINT_ID_HEADER]: input.pointId }),
      [SCOPE_KIND_HEADER]: input.scopeKind,
      [SCOPE_ID_HEADER]: input.scopeId,
      [ORG_ID_HEADER]: input.orgId,
      ...(input.mark === undefined ? {} : { [MARK_HEADER]: input.mark }),
    })
    if (!scope.success) {
      throw validationError('作用域或所属组织不合契约', scope.error.issues.map((issue) => ({
        path: issue.path.join('.') || SCOPE_KIND_HEADER,
        code: issue.code,
        message: issue.message,
      })))
    }
    const mark = input.mark === undefined ? routineMark() : parseMarkHeader(input.mark)
    if (!mark) {
      throw validationError('安全标记不合契约', [
        { path: MARK_HEADER, code: 'invalid_mark', message: '安全标记不合契约' },
      ])
    }
    const placement = await this.place(
      userId,
      scope.data[SCOPE_KIND_HEADER],
      scope.data[SCOPE_ID_HEADER],
      scope.data[ORG_ID_HEADER],
      mark,
    )

    let pointId: number | null = null
    if (input.pointId !== undefined) {
      const parsed = PointIdHeaderSchema.safeParse(input.pointId)
      if (!parsed.success) {
        throw validationError('关联点位 id 不合法', [
          { path: POINT_ID_HEADER, code: 'invalid_point_id', message: '点位 id 必须是正整数' },
        ])
      }
      pointId = Number(parsed.data)
      if (!Number.isSafeInteger(pointId) || pointId <= 0 || pointId > 2_147_483_647) {
        throw validationError('关联点位 id 不合法', [
          { path: POINT_ID_HEADER, code: 'invalid_point_id', message: '点位 id 超出范围' },
        ])
      }
      await this.requireReadablePoint(userId, placement, pointId)
    }

    const bytes = toBytes(input.body)
    if (bytes.byteLength === 0) {
      throw validationError('证据内容为空', [
        { path: 'body', code: 'empty_body', message: '证据内容不能为空' },
      ])
    }
    if (bytes.byteLength > MAX_EVIDENCE_BYTES) {
      throw new PayloadTooLargeException({
        message: `证据内容超过上传上限（${MAX_EVIDENCE_BYTES} 字节）`,
        statusCode: 413,
      })
    }

    const id = randomUUID()
    const objectKey = buildEvidenceObjectKey(id)
    try {
      await this.storage.put(objectKey, bytes, EVIDENCE_CONTENT_TYPE)
    } catch (err) {
      this.logger.error(`证据对象写入失败（record=${id}）：${err instanceof Error ? err.message : String(err)}`)
      throw new ServiceUnavailableException('证据存储暂不可用')
    }

    let row: EvidenceRecordRow
    try {
      row = await this.repo.create({
        id,
        pointId,
        organizationId: placement.organizationId,
        createdById: userId,
        taskforceMembershipId: placement.taskforceMembershipId,
        mark,
        bucket: this.storage.bucket,
        objectKey,
        originalName: name.name,
        contentType: EVIDENCE_CONTENT_TYPE,
      })
    } catch (err) {
      await this.storage.delete(objectKey).catch(() => undefined)
      throw err
    }

    try {
      await this.queue.enqueueProcessEvidence(row.id)
    } catch (err) {
      this.logger.error(`证据入队失败（record=${row.id}）：${err instanceof Error ? err.message : String(err)}`)
      await this.repo.markFailed(row.id, EVIDENCE_PROCESSING_FAILED_MESSAGE).catch(() => undefined)
      // 入队失败即无消费者：删除已写对象，避免孤儿（记录保留 failed 供观察）
      await this.storage.delete(objectKey).catch(() => undefined)
      throw new ServiceUnavailableException('证据处理队列暂不可用')
    }

    return toDto(row)
  }

  async getRecord(userId: string, id: string): Promise<EvidenceRecordDto> {
    return toDto(await this.fetchReadable(userId, id))
  }

  async getContent(userId: string, id: string): Promise<{
    readonly bytes: Uint8Array
    readonly contentType: string
    readonly originalName: string
  }> {
    const row = await this.fetchReadable(userId, id)
    try {
      return {
        bytes: await this.storage.get(row.objectKey),
        contentType: EVIDENCE_CONTENT_TYPE,
        originalName: row.originalName,
      }
    } catch (err) {
      this.logger.error(`证据对象读取失败（record=${id}）：${err instanceof Error ? err.message : String(err)}`)
      throw new ServiceUnavailableException('证据存储暂不可用')
    }
  }

  private async fetchReadable(userId: string, id: string): Promise<EvidenceRecordRow> {
    const { affiliations, parents } = await this.access(userId)
    if (!hasPermission(affiliations, 'evidence:read')) {
      await this.recordHiddenEvidence(userId, null, 'permission')
      throw new ForbiddenException('没有这个权限')
    }
    const row = await this.repo.findById(id)
    if (!row) throw new NotFoundException('证据记录不存在')
    const org = await this.points.organizationOf(row.organizationId)
    const decision = decidePointAllowance(
      affiliations,
      {
        orgId: row.organizationId,
        createdBy: row.createdById,
        mark: toMark(row.clearance, row.categories),
        orgEnabled: org?.enabled ?? false,
      },
      'evidence:read',
      userId,
      parents,
    )
    if (!decision.allowed) {
      if (decision.reason === 'permission') {
        await this.recordHiddenEvidence(userId, id, 'permission')
        throw new ForbiddenException('没有这个权限')
      }
      await this.recordHiddenEvidence(userId, id, decision.reason)
      throw new NotFoundException('证据记录不存在')
    }
    return row
  }

  /**
   * 所属组织必须是这条作用域碰得到的启用组织。非常规标记还要同一角色持有 mark:assign：
   * 两个角色各持一半不算。专班名单外与范围不符相同：对外像记录不存在，审计记下真实原因。
   * 没有建立权限仍是 403。返回的要求在挂接点位时还要和 point:read 一起再判一次。
   */
  private async place(
    userId: string,
    scopeKind: string,
    scopeId: string,
    orgId: string,
    mark: SecurityMark,
  ): Promise<Placement> {
    const { affiliations, parents } = await this.access(userId)
    const named = namedScope(affiliations, scopeKind, scopeId)
    const org = named ? await this.points.organizationOf(orgId) : null
    if (!named || !org) {
      await this.recordHiddenEvidence(userId, null, 'scope')
      throw new ForbiddenException('不能建立证据')
    }
    const target = {
      orgId: org.id,
      createdBy: userId,
      mark,
      orgEnabled: org.enabled,
    }
    const requirements: AllowanceRequirement[] = [{ permission: 'evidence:create', target }]
    if (!isRoutine(mark)) requirements.push({ permission: 'mark:assign', target })
    const decision = decideJointAllowance([named], requirements, userId, parents)
    if (!decision.allowed) {
      if (named.reachOrganizationIds && decision.reason === 'scope') {
        await this.recordHiddenEvidence(userId, null, 'scope')
        throw new NotFoundException('证据记录不存在')
      }
      await this.recordHiddenEvidence(userId, null, decision.reason)
      throw new ForbiddenException('不能建立证据')
    }
    return {
      organizationId: org.id,
      affiliation: named,
      parents,
      taskforceMembershipId: named.reachOrganizationIds ? named.id : null,
      requirements,
    }
  }

  /** 只改这一条证据的标记。范围或标记不通过时对外与记录不存在相同。 */
  async assignMark(userId: string, id: string, dto: AssignMarkDto): Promise<AssignMarkResult> {
    const { affiliations, parents } = await this.access(userId)
    const named = namedScope(affiliations, dto.scopeKind, dto.scopeId)
    if (!named || !hasPermission([named], 'mark:assign')) {
      await this.recordHiddenEvidence(userId, null, named ? 'permission' : 'scope')
      throw new ForbiddenException('没有这个权限')
    }
    const row = await this.repo.findById(id)
    if (!row) throw new NotFoundException('证据记录不存在')
    const org = await this.points.organizationOf(row.organizationId)
    const current = toMark(row.clearance, row.categories)
    const decision = decideMarkAssignment(
      [named],
      { orgId: row.organizationId, createdBy: row.createdById, orgEnabled: org?.enabled ?? false },
      current,
      dto.mark,
      userId,
      parents,
    )
    if (!decision.allowed) {
      if (decision.reason === 'permission') {
        await this.recordHiddenEvidence(userId, id, 'permission')
        throw new ForbiddenException('没有这个权限')
      }
      await this.recordHiddenEvidence(userId, id, decision.reason)
      throw new NotFoundException('证据记录不存在')
    }
    const actor = await this.points.actorOf(userId)
    if (!actor) throw new NotFoundException('证据记录不存在')
    await this.repo.assignMark(
      {
        evidenceId: id,
        before: current,
        after: dto.mark,
        occurredAt: new Date(this.clock.now()),
        actorLogin: actor.loginName,
        actorDisplay: actor.displayName,
      },
      this.auditFailure,
    )
    return { id, mark: dto.mark }
  }

  /**
   * 挂接不另设权限点：建立这条证据的那个角色还要按 point:read 碰得到目标点位。
   * 建立证据和读取点位分在两个角色上时拒绝；范围或标记不通过对外与点位不存在相同。
   */
  private async requireReadablePoint(userId: string, placement: Placement, pointId: number): Promise<void> {
    const point = await this.points.findById(pointId)
    if (!point) throw new NotFoundException('执法点位不存在')
    const decision = decideJointAllowance(
      [placement.affiliation],
      [
        ...placement.requirements,
        {
          permission: 'point:read',
          target: {
            orgId: point.organizationId,
            createdBy: point.createdById,
            mark: toMark(point.clearance, point.categories),
            orgEnabled: point.organizationEnabled,
          },
        },
      ],
      userId,
      placement.parents,
    )
    if (decision.allowed) return
    if (decision.failed === -1) {
      await this.recordHiddenEvidence(userId, null, 'permission')
      throw new ForbiddenException('不能建立证据')
    }
    await this.recordHiddenPoint(userId, pointId, decision.reason)
    throw new NotFoundException('执法点位不存在')
  }

  private async recordHiddenEvidence(
    userId: string,
    evidenceId: string | null,
    reason: AllowanceReason,
  ): Promise<void> {
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const actor = await this.points.actorOf(userId)
      if (!actor) return
      await this.points.recordEvidenceDenial({
        occurredAt: new Date(this.clock.now()),
        actorLogin: actor.loginName,
        actorDisplay: actor.displayName,
        evidenceId,
        reason,
      })
    } catch (error) {
      this.logger.error(`evidence.denied 审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async recordHiddenPoint(userId: string, pointId: number, reason: AllowanceReason): Promise<void> {
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const actor = await this.points.actorOf(userId)
      if (!actor) return
      await this.points.recordDenial({
        occurredAt: new Date(this.clock.now()),
        actorLogin: actor.loginName,
        actorDisplay: actor.displayName,
        pointId,
        reason,
      })
    } catch (error) {
      this.logger.error(`point.denied 审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async access(userId: string): Promise<{
    affiliations: AllowanceAffiliation[]
    parents: Map<string, string | null>
  }> {
    const [rows, parents] = await Promise.all([
      this.points.affiliationsFor(userId),
      this.points.parentMap(),
    ])
    const affiliations: AllowanceAffiliation[] = []
    for (const row of rows) {
      const affiliation = toAffiliation(row, userId)
      if (affiliation) affiliations.push(affiliation)
    }
    return { affiliations, parents }
  }
}

function toAffiliation(row: PointAffiliationRow, userId: string): AllowanceAffiliation | undefined {
  if (!isDataScope(row.dataScope)) return undefined
  const roles: AllowanceRole[] = []
  for (const role of row.roles) {
    if (!isClearance(role.clearance)) continue
    const categories: Category[] = []
    let categoriesOk = true
    for (const category of role.categories) {
      if (!isCategory(category)) {
        categoriesOk = false
        break
      }
      categories.push(category)
    }
    if (!categoriesOk) continue
    const permissions: PermissionId[] = []
    for (const permission of role.permissions) {
      if (isPermission(permission)) permissions.push(permission)
    }
    roles.push({
      id: role.id,
      enabled: role.enabled,
      permissions,
      clearance: role.clearance,
      categories,
    })
  }
  return {
    id: row.id,
    enabled: row.organizationEnabled,
    organizationId: row.organizationId,
    dataScope: row.dataScope,
    userId,
    roles,
    ...(row.reachOrganizationIds ? { reachOrganizationIds: row.reachOrganizationIds } : {}),
  }
}

/** 点名的作用域必须种类相符。用组织归属的标识去套专班，或反过来，都当没点到。 */
function namedScope(
  affiliations: readonly AllowanceAffiliation[],
  scopeKind: string,
  scopeId: string,
): AllowanceAffiliation | undefined {
  const named = affiliations.find((item) => item.id === scopeId)
  if (!named) return undefined
  const taskforce = named.reachOrganizationIds !== undefined
  if (scopeKind === 'taskforce') return taskforce ? named : undefined
  if (scopeKind === 'orgAffiliation') return taskforce ? undefined : named
  return undefined
}

function hasPermission(affiliations: readonly AllowanceAffiliation[], permission: PermissionId): boolean {
  return affiliations.some(
    (affiliation) =>
      affiliation.enabled &&
      affiliation.roles.some((role) => role.enabled && role.permissions.includes(permission)),
  )
}

function isDataScope(value: string): value is DataScope {
  return (DATA_SCOPES as readonly string[]).includes(value)
}

function isPermission(value: string): value is PermissionId {
  return PERMISSIONS.some((item) => item.id === value)
}

function isClearance(value: string): value is Clearance {
  return (CLEARANCES as readonly string[]).includes(value)
}

function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value)
}

function routineMark(): SecurityMark {
  return { clearance: 'routine', categories: [] }
}

function isRoutine(mark: SecurityMark): boolean {
  return mark.clearance === 'routine' && mark.categories.length === 0
}

function toMark(clearance: string, categories: readonly string[]): SecurityMark {
  if (!isClearance(clearance) || !categories.every(isCategory)) {
    throw new Error('点位安全标记无法识别')
  }
  return { clearance, categories: [...categories] }
}

function isOctetStream(contentType: string | undefined): boolean {
  if (!contentType) return false
  return contentType.split(';')[0]?.trim().toLowerCase() === EVIDENCE_CONTENT_TYPE
}

function toBytes(body: unknown): Uint8Array {
  if (Buffer.isBuffer(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  if (body instanceof Uint8Array) return body
  return new Uint8Array(0)
}

function validationError(message: string, issues: readonly ValidationIssue[]): BadRequestException {
  return new BadRequestException({ message, issues })
}

function toDto(row: EvidenceRecordRow): EvidenceRecordDto {
  return {
    id: row.id,
    pointId: row.pointId,
    originalName: row.originalName,
    contentType: row.contentType,
    bytes: row.bytes,
    sha256: row.sha256,
    status: row.status,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    orgId: row.organizationId,
    createdBy: row.createdById,
    mark: toMark(row.clearance, row.categories),
    contentPath: evidenceContentPath(row.id),
  }
}
