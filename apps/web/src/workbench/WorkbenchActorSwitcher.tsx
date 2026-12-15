// 演示身份切换器（#199 / 规格 §3）：仅显式 demo 装配时出现在业务端顶栏。
// 纯展示组件：显示 3 个种子演示用户的姓名与「主管 / 办案人员」标识，
// 不读取真实 CurrentUser / 权限点；切换动作由父级通过 onChange 接管。
import { Radio } from 'antd'
import { DEMO_ROLE_LABELS, type DemoActor } from '@ne/contracts'
import { resolveDemoActor } from './actor.js'
import { WORKBENCH_SEED_ACTOR_LIST } from './seeds.js'

export interface WorkbenchActorSwitcherProps {
  actors?: readonly DemoActor[]
  value?: string
  onChange: (actorId: string) => void
  label?: string
}

export function WorkbenchActorSwitcher({
  actors = WORKBENCH_SEED_ACTOR_LIST,
  value,
  onChange,
  label = '演示身份',
}: WorkbenchActorSwitcherProps) {
  const current = value ?? resolveDemoActor().id
  return (
    <div className="ne-demo-actor" data-testid="workbench-actor-switcher">
      <span className="ne-demo-actor__label">{label}</span>
      <Radio.Group
        className="ne-demo-actor__group"
        size="small"
        aria-label={label}
        value={current}
        onChange={(event) => onChange(String(event.target.value))}
      >
        {actors.map((actor) => (
          <Radio key={actor.id} value={actor.id} className="ne-demo-actor__option">
            {`${actor.displayName}（${DEMO_ROLE_LABELS[actor.demoRole]}）`}
          </Radio>
        ))}
      </Radio.Group>
    </div>
  )
}

export default WorkbenchActorSwitcher
