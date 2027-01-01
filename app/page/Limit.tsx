// How much of a limit is used, and how far it will go.
import type { Usage } from '../shared/types.ts'

const DAY = 24 * 60 * 60

const when = (time: number) => {
  const away = time - Date.now() / 1000
  return new Date(time * 1000).toLocaleString('en-GB', {
    ...(away > DAY / 2 && { weekday: 'short' }),
    ...(away > 6 * DAY && { day: 'numeric', month: 'short' }), // the same weekday could be meant twice
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** When the limit is reached at this pace, or how much is used when it starts again. */
export const forecast = ({ used, resets, pace }: Usage) => {
  const again = `starts again ${when(resets)}`
  if (used >= 100) {
    return `used up, ${again}`
  }
  if (!pace) {
    return again
  }
  const speed = `about ${Math.round(pace.used)}% ${pace.per === 'day' ? 'a day' : 'an hour'}`
  if (pace.atReset < 100) {
    return `${speed}, ${Math.round(pace.atReset)}% when it ${again}`
  }
  const left = ((100 - used) / pace.used) * (pace.per === 'day' ? DAY : 60 * 60)
  return `${speed}, used up ${when(Date.now() / 1000 + left)}, ${again}`
}

/** In short, the forecast is only shown when the limit will not last. */
export const Limit = ({ usage, isShort = false }: { usage: Usage; isShort?: boolean }) => {
  const name = `${usage.agent}, ${usage.limit}`
  const isOver = Math.max(usage.used, usage.pace?.atReset ?? 0) >= 100
  return (
    <div className="limit" title={forecast(usage)}>
      <div>
        <span>{name}</span>
        <span>{Math.round(usage.used)}% used</span>
      </div>
      <meter min={0} max={100} value={usage.used} className={isOver ? 'over' : ''} aria-label={name} />
      {(isOver || !isShort) && (
        <p className="hint">
          {isOver && '⚠ '}
          {forecast(usage)}
        </p>
      )}
    </div>
  )
}
