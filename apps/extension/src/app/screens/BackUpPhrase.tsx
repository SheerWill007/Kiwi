import { Button, buttonVariants, Notice } from '@kiwi-wallet/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';

import { PasswordField, TextField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { send } from '../client.ts';
import { request, useWallet } from '../wallet.ts';

const plural = (words: readonly string[]) => `${String(words.length)} words`;

/** Shows the phrase to write down. The wallet already exists, so closing this loses nothing. */
export function BackUpPhrase() {
  const words = useWallet((store) => store.words);
  if (!words) {
    return (
      <Screen
        title="Back up your recovery phrase"
        back="/"
        intro="These words are the only way back to your accounts if you lose this device. Have a pen and paper ready."
      >
        <AskForPhrase />
      </Screen>
    );
  }
  return (
    <Screen
      title={`Write down these ${plural(words)}`}
      intro="They are the only way back to your accounts if you lose this device. Write them on paper, in this order."
    >
      <HiddenWords words={words} />
      <PhraseWarning />
      <div className="flex flex-wrap gap-3">
        <Link to="/backup/check" className={buttonVariants()}>
          I wrote them down
        </Link>
        <Link to="/" className={buttonVariants({ variant: 'quiet' })}>
          Do this later
        </Link>
      </div>
    </Screen>
  );
}

/** Shows the phrase of a wallet that is already backed up. */
export function ShowPhrase() {
  const words = useWallet((store) => store.words);
  return (
    <Screen title="Your recovery phrase" back="/settings">
      <PhraseWarning />
      {words ? <HiddenWords words={words} /> : <AskForPhrase />}
    </Screen>
  );
}

function PhraseWarning() {
  return (
    <Notice>
      Whoever sees these words can take everything. Kiwi asks for them only when you import a
      wallet, and nobody needs them to help you.
    </Notice>
  );
}

function AskForPhrase() {
  return (
    <Form
      onSubmit={async (field) => {
        useWallet.setState({
          words: await send('revealPhrase', { password: field('password') }),
        });
      }}
    >
      <PasswordField />
      <Submit busy="Checking…">Continue</Submit>
    </Form>
  );
}

function HiddenWords({ words }: { readonly words: readonly string[] }) {
  const [isShown, setShown] = useState(false);
  return isShown ? (
    <Words>
      {words.map((word, at) => (
        <li key={at} className="flex items-baseline gap-2.5 bg-ink px-3 py-2">
          <span className="w-5 text-right text-xs text-moss">{at + 1}</span>
          <span className="font-mono">{word}</span>
        </li>
      ))}
    </Words>
  ) : (
    <div className="flex flex-col items-start gap-4 border border-line p-5">
      <p>Make sure nobody can see your screen.</p>
      <Button
        variant="secondary"
        onClick={() => {
          setShown(true);
        }}
      >
        Show the {plural(words)}
      </Button>
    </div>
  );
}

const Words = ({ children }: { readonly children: ReactNode }) => (
  <ol
    aria-label="Recovery phrase"
    className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-3"
  >
    {children}
  </ol>
);

/** Three different positions, in order. */
function pickPositions(count: number): number[] {
  const positions = Array.from({ length: count }, (_, at) => at + 1);
  const random = crypto.getRandomValues(new Uint32Array(count));
  return positions
    .sort((one, other) => (random[one - 1] ?? 0) - (random[other - 1] ?? 0))
    .slice(0, 3)
    .sort((one, other) => one - other);
}

/** Asks for three of the words, because a phrase that was copied wrong is no backup at all. */
export function CheckPhrase() {
  const navigate = useNavigate();
  const words = useWallet((store) => store.words);
  const [positions] = useState(() => pickPositions(words?.length ?? 12));
  const [filled, setFilled] = useState<ReadonlySet<number>>(new Set());

  // Three words, twelve seeds.
  useEffect(() => {
    useWallet.setState({ lit: filled.size * 4 });
    return () => {
      useWallet.setState({ lit: 0 });
    };
  }, [filled]);

  if (!words) return <Navigate to="/backup" replace />;

  return (
    <Screen title="Check your copy" back="/backup" intro="Type these three words from your paper.">
      <Form
        onSubmit={async (field) => {
          const answers = positions.map((position) => ({
            position,
            word: field(`word-${String(position)}`),
          }));
          await request('confirmBackup', { answers });
          // Leaving this screen also forgets the words.
          await navigate('/', { replace: true });
        }}
      >
        {positions.map((position) => (
          <TextField
            key={position}
            name={`word-${String(position)}`}
            label={`Word ${String(position)}`}
            spellCheck={false}
            autoCapitalize="none"
            className="font-mono"
            onChange={({ target }) => {
              const next = new Set(filled);
              if (target.value.trim()) next.add(position);
              else next.delete(position);
              setFilled(next);
            }}
          />
        ))}
        <Submit busy="Checking…">Check</Submit>
      </Form>
    </Screen>
  );
}
