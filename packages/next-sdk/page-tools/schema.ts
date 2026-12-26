import { z } from 'zod'

const stepExpectSchema = z
  .object({
    role: z.string().regex(/\S/).optional(),
    name: z.string().regex(/\S/).optional()
  })
  .strict()

const stepCommonFields = {
  id: z.string().min(1).optional(),
  expect: stepExpectSchema.optional().describe('须有 index，提供 role 或 name 至少一项，均不可为空白'),
  settle: z
    .enum(['after', 'none', 'ready'])
    .optional()
    .describe('ready：显式依赖屏障，等待可观测请求及新增/激活加载指示落定至整批截止')
}
const stepIndex = z.number().int().min(0)
export const batchStepSchema = z.discriminatedUnion('action', [
  z.object({ ...stepCommonFields, action: z.literal('click'), index: stepIndex }),
  z.object({ ...stepCommonFields, action: z.literal('fill'), index: stepIndex, text: z.string() }),
  z.object({ ...stepCommonFields, action: z.literal('select'), index: stepIndex, text: z.string() }),
  z.object({ ...stepCommonFields, action: z.literal('hover'), index: stepIndex }),
  z.object({
    ...stepCommonFields,
    action: z.literal('scroll'),
    index: stepIndex.optional(),
    down: z.boolean().optional(),
    right: z.boolean().optional(),
    numPages: z.number().optional(),
    pixels: z.number().int().min(0).optional(),
    percent: z.number().min(0).max(100).optional()
  })
])
export type BatchStep = z.infer<typeof batchStepSchema>
export type BatchStepAction = BatchStep['action']
export type BatchStepExpectation = NonNullable<BatchStep['expect']>
export type BatchSettlePolicy = 'smart' | 'endOnly' | 'each'

export const inputSchema = z.object({
  action: z.enum([
    'browserState',
    'click',
    'fill',
    'select',
    'scroll',
    'executeJavascript',
    'searchTree',
    'hover',
    'clipboard',
    'batch'
  ] as const)
    .describe(`执行的动作名称。'click', 'fill', 'select', 'hover' 需要元素索引 #N：当前上下文还没有该页面有效的 #N 时，先调用 'browserState' 或 'searchTree' 获取；这些动作成功后会返回最新页面状态。
      batch: '顺序执行steps中的click/fill/select/scroll/hover；只使用已获取的编号，遇阻即停，提交类动作独立调用。',
      browserState: '查询整个页面的浏览器状态;返回页面的标题、URL、YAML格式的语义化页面树',
      click: '根据元素索引点击;',
      fill: '根据元素索引填写文本（目标为 input、textarea 或 contenteditable 编辑宿主，索引来自 browserState 或 searchTree 结果中的 #N）;';
      select: '根据元素索引选择原生下拉框（<select>）的选项，text 为选项文字或 value;';
      scroll: '滚动页面的动作，可以指定水平滚动还是上下滚动; 不带元素索引时：滚动整个文档，文档本身不能沿该方向滚动时改为滚动视口中央所在的可滚动容器（找不到时取视口内可见面积最大的可滚动容器）。带元素索引时：滚动该元素，元素本身不能滚动时滚动其最近的可滚动祖先元素；快照中带 [scrollable=...] 的元素是可滚动区域，传它的编号即可滚动该区域。文档和容器都不能原生滚动时，会在目标元素（或视口中央）派发滚轮事件，用于自行处理滚轮的区域（自绘列表、时间线、地图）。结果会注明实际滚动的容器'
      executeJavascript: '执行javascript代码'
      searchTree: '按关键词搜索无障碍树，返回带行号的匹配节点及上下文，无需获取全量树。适合快速定位特定元素（如所有按钮、特定名称的链接等），显著减少上下文消耗。必须提供 query 参数。'
      hover: '根据元素索引悬浮（hover）目标元素; 触发 mouseover/mouseenter 等事件，用于显示 tooltip、展开悬浮菜单等交互; 操作后自动返回最新页面状态。
      clipboard: '读取系统剪切板或复制到剪切板， 依赖 text 参数， text有内容则为写入剪切板，没有内容则为读取剪切板。
      '
  `),
  batchId: z.string().optional().describe('调用方批次标识，原样用于回执关联'),
  sessionId: z.string().optional().describe('browserState返回的当前会话标识；不匹配时零副作用拒绝'),
  expectedRev: z.number().int().min(0).optional().describe('预期快照版本；获锁后与当前rev比较，不匹配时拒绝'),
  settlePolicy: z
    .enum(['smart', 'endOnly', 'each'])
    .optional()
    .describe('批内等待策略，默认smart；endOnly仅批末等待，each每步完整等待'),
  dispatchDeadlineMs: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('传输层请求截止时间（Unix 毫秒），过期不启动操作'),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(25_000)
    .optional()
    .describe('整批预算毫秒，含排队，默认20000；普通单次等待另受2000毫秒上限约束，ready使用整批剩余预算'),
  stopOnValidationError: z.boolean().optional().describe('是否在新校验错误出现时停止批次，默认true'),
  steps: z
    .array(batchStepSchema)
    .min(1)
    .max(50)
    .optional()
    .describe('非空顺序步骤，仅允许click/fill/select/scroll/hover；默认最多20步，硬上限50'),
  index: z
    .number()
    .min(0)
    .optional()
    .describe('执行动作 of the element index, 动作为 click,fill,select,hover时，必须提供元素索引'),
  text: z
    .string()
    .optional()
    .describe(
      '执行动作的文本内容, 动作为 fill,select 时，必须提供文本内容；动作为 clipboard时， text有内容则为写入剪切板，没有内容则为读取剪切板'
    ),
  down: z.boolean().optional().describe('执行上下滚动时，必须提供down参数'),
  right: z.boolean().optional().describe('执行水平滚动方向, 必须提供right参数'),
  numPages: z
    .number()
    .optional()
    .describe(
      '执行动作的滚动页数, 动作为 scroll 且上下滚动时，可以提供滚动页数，建议每次滚动0.1页，该值不要大于5；水平滚动不读取该参数.'
    ),
  pixels: z.number().int().min(0).optional().describe('执行动作的滚动像素数，动作为 scroll时，可以提供滚动像素数'),
  percent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe(
      '动作为 scroll 时可选：直接滚动到目标区域的百分比位置（0 为顶部，100 为底部），提供时不需要 down、numPages、pixels。适合在很长的列表里先跳到大致位置，再根据看到的内容微调'
    ),
  script: z.string().optional().describe('执行的javascript代码，动作为 executeJavascript时，必须提供script参数'),
  query: z
    .string()
    .optional()
    .describe(
      '搜索关键词，动作为 searchTree 时必须提供。支持按 role（如 button、link）、节点名称、状态（如 checked）或 ref 索引（如 #3）搜索'
    ),
  contextLines: z
    .number()
    .int()
    .min(0)
    .max(10)
    .default(2)
    .describe('searchTree 时每个命中行前后保留的上下文行数，默认 2'),
  maxMatches: z.number().int().min(1).max(50).default(20).describe('searchTree 时最大返回分组数，默认 20'),
  responseMode: z
    .enum(['full', 'diff', 'both'] as const)
    .optional()
    .default('diff')
    .describe(
      '返回浏览器状态的模式。full: 仅返回当前全量 A11y 树；diff: 仅返回与上一次状态的增量差异；both: 同时返回全量 A11y 树与增量差异。默认值为 diff。'
    )
})

export type PageAgentToolInput = z.infer<typeof inputSchema>
export type PageAgentToolRawInput = z.input<typeof inputSchema>

/** Stateless, zero side-effect validation shared by both public tool entrances. */
export function validateBatchInputStructure(raw: unknown) {
  const parsed = inputSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const args = parsed.data
  if (args.action === 'batch') {
    if (!args.steps?.length) return undefined
    for (const step of args.steps) {
      if (step.expect && (step.index === undefined || (!step.expect.role && !step.expect.name))) return undefined
      if (step.action === 'scroll' && step.down === undefined && step.right === undefined && step.percent === undefined)
        return undefined
    }
    const ids = args.steps.map((step, i) => step.id ?? `s${i + 1}`)
    if (new Set(ids).size !== ids.length) return undefined
  }
  return args
}
