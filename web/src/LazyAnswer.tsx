import { lazy, Suspense } from 'react'

type Props = { text: string }

function Plain({ text }: Props) {
  return <div className="answer-plain">{text}</div>
}

// Opening a project or composing a question does not need a Markdown parser.
// A transient loss of the local service should still leave the text readable.
const Markdown = lazy(() =>
  import('./Answer')
    .then(({ Answer }) => ({ default: Answer as React.ComponentType<Props> }))
    .catch(() => ({ default: Plain })),
)

export function Answer(props: Props) {
  return (
    <Suspense fallback={<Plain {...props} />}>
      <Markdown {...props} />
    </Suspense>
  )
}
