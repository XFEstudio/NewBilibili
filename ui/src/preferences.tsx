import { useState, type CSSProperties } from 'react'
import { AppWindow, Check, PanelsTopLeft, RotateCcw, UsersRound, X } from 'lucide-react'
import { DesktopOptions, LevelingOption } from './DesktopOptions'
import { DEFAULT_RATIO } from './feed'
import type { Prefs } from './utils'

type Props = { prefs: Prefs; save: (prefs: Partial<Prefs>) => void }
export function Ratio({prefs: { ratio }, save}: Props) {
  return <label className="ratio" title="调整首页推荐中已关注 UP 主的目标占比">
    <UsersRound size={17} />关注占比
    <input type="range" min="0" max="100" step="1" aria-label="已关注 UP 主目标占比"
      style={{'--value': ratio + '%'} as CSSProperties} value={ratio}
      onChange={e => save({ratio: e.target.valueAsNumber})} />
    <output>{ratio}%</output>
  </label>
}

type WindowMode = { separate?: boolean; setSeparate?: (value: boolean) => void }

export function Settings({prefs, save, separate = false, setSeparate}: Props & WindowMode) {
  const [entry, setEntry] = useState('')
  return <div className="settings">
    <h1>偏好设置</h1>
    <section>
      <h2>首页推荐</h2>
      <p>登录后，首页会按这个目标占比推荐已关注 UP 主的视频。调整后自动保存在本机。</p>
      <div className="row">
        <Ratio {...{prefs, save}} />
        <button className="text-btn" onClick={() => save({ratio: DEFAULT_RATIO})}><RotateCcw size={15} />恢复 {DEFAULT_RATIO}%</button>
      </div>
      <div className="presets">
        {[[0,'只看发现'], [25,'偏向发现'], [50,'各占一半'], [75,'优先关注'], [100,'只看关注']].map(([ratio, label]) =>
          <button key={ratio} className={ratio === prefs.ratio ? 'active' : ''} aria-pressed={ratio === prefs.ratio} onClick={() => save({ratio: Number(ratio)})}>
            {ratio === prefs.ratio && <Check size={15} />}{label}
          </button>)}
      </div>
    </section>
    <section>
      <h2>播放窗口</h2>
      <p>独立窗口模式下，主窗口保留列表和 UP 主空间，视频、番剧和直播共用一个播放窗口。</p>
      <div className="presets window-mode" role="group" aria-label="播放窗口">
        <button aria-pressed={!separate} className={!separate ? 'active' : ''} onClick={() => setSeparate?.(false)}>
          <AppWindow size={17}/>当前窗口</button>
        <button aria-pressed={separate} className={separate ? 'active' : ''} onClick={() => setSeparate?.(true)}>
          <PanelsTopLeft size={17}/>独立窗口</button>
      </div>
    </section>
    <LevelingOption/>
    <DesktopOptions/>
    <section>
      <h2>屏蔽关键词</h2>
      <p>首页会自动过滤标记为广告、推广的卡片。你还可以按视频标题和 UP 主昵称过滤内容。</p>
      <form className="row" onSubmit={e => {
        e.preventDefault()
        const words = entry.split(/[,，、\n]/).map(v => v.trim()).filter(Boolean)
        if (words.length) save({keywords: [...new Set([...prefs.keywords, ...words])]})
        setEntry('')
      }}>
        <input type="text" value={entry} onChange={e => setEntry(e.target.value)} placeholder="输入关键词，多个用逗号分隔" maxLength={256} />
        <button className="primary" disabled={!entry.trim()}>添加</button>
      </form>
      <div className="tags">{prefs.keywords.map(word => <button key={word}
        onClick={() => save({keywords: prefs.keywords.filter(w => w !== word)})}>{word}<X size={14}/></button>)}</div>
    </section>
    <section>
      <h2>不推荐的 UP 主 · {prefs.blockedCreators.length}</h2>
      <p>在视频卡片的更多菜单中添加。这里的屏蔽仅影响首页推荐，不会取消关注。</p>
      <div className="tags">{prefs.blockedCreators.map(id => <button key={id}
        onClick={() => {
          const names = {...prefs.names}
          delete names[id]
          save({blockedCreators: prefs.blockedCreators.filter(v => v !== id), names})
        }}>{prefs.names[id] || id}<X size={14} /></button>)}</div>
    </section>
    <section className="row">
      <h2>已隐藏 {prefs.hiddenIds.length} 个视频</h2>
      <button className="text-btn" disabled={!prefs.hiddenIds.length} onClick={() => save({hiddenIds: []})}>全部恢复</button>
    </section>
    <p>NewBilibili 0.4.0 · 非官方桌面客户端</p>
  </div>
}
