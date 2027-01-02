// A picture in the chat. Most come as the name of a file, and the page asks for one only when it is in
// sight: all those of a long session together can be very large.
import { createContext, useContext, useEffect, useRef, useState } from 'react'

/** Asks for a picture that the chat names, and returns an address that holds all of it. */
export const LoadPicture = createContext<(href: string) => Promise<string>>(() => new Promise(() => {}))

const isWhole = (from: string) => from.startsWith('data:')

export const Picture = ({ from, name }: { from: string; name: string }) => {
  const load = useContext(LoadPicture)
  const [address, setAddress] = useState(isWhole(from) ? from : null)
  const [problem, setProblem] = useState<string | null>(null)
  const [isLarge, setLarge] = useState(false)
  const box = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (isWhole(from) || !box.current) {
      return
    }
    const watch = new IntersectionObserver(seen => {
      if (seen.some(({ isIntersecting }) => isIntersecting)) {
        watch.disconnect()
        load(from).then(setAddress, error => setProblem(error.message))
      }
    })
    watch.observe(box.current)
    return () => watch.disconnect()
  }, [from, load])
  if (problem) {
    return (
      <span className="hint">
        {name}: {problem}
      </span>
    )
  }
  return (
    <button
      ref={box}
      type="button"
      className={address ? 'picture' : 'picture coming'}
      title={isLarge ? 'Smaller' : 'Larger'}
      onClick={() => setLarge(!isLarge)}
    >
      {address && <img src={address} alt={name} className={isLarge ? 'large' : ''} />}
    </button>
  )
}
