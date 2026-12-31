import { Field, Input, PasswordInput, Textarea } from '@kiwi-wallet/ui';
import type { ComponentProps, ReactNode } from 'react';

import { LIMITS } from '../protocol.ts';
import { FieldError, useFieldError } from './Form.tsx';

/**
 * For every field that takes a secret. Chrome's enhanced spell check sends what people type to Google, and
 * without "off" it writes the text to disk, to restore the page after a crash.
 */
const SECRET = {
  spellCheck: false,
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'none',
} as const;

interface TextProps {
  readonly name: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
}

export function TextField({ name, label, hint, ...props }: TextProps & ComponentProps<'input'>) {
  return (
    <Field label={label} hint={hint} error={useFieldError(name)}>
      {(control) => <Input name={name} autoComplete="off" {...props} {...control} />}
    </Field>
  );
}

export function PasswordField({
  name = 'password',
  label = 'Password',
  hint,
  isNew = false,
  ...props
}: Partial<TextProps> & { readonly isNew?: boolean; readonly autoFocus?: boolean }) {
  return (
    <Field label={label} hint={hint} error={useFieldError(name)}>
      {(control) => (
        <PasswordInput
          name={name}
          {...SECRET}
          autoComplete={isNew ? 'new-password' : 'current-password'}
          {...props}
          {...control}
        />
      )}
    </Field>
  );
}

/** A recovery phrase, which people check while they type it. */
export function PhraseField(props: TextProps) {
  return (
    <Field label={props.label} hint={props.hint} error={useFieldError(props.name)}>
      {(control) => (
        <Textarea name={props.name} rows={4} className="font-mono" {...SECRET} {...control} />
      )}
    </Field>
  );
}

/** The link of an app. It holds the key of a line to that app, so the browser must not remember it. */
export function LinkField() {
  return (
    <Field
      label="Link from the app"
      hint="It begins with wc: and is quite long."
      error={useFieldError('link')}
    >
      {(control) => (
        <Textarea name="link" rows={3} className="font-mono" {...SECRET} {...control} />
      )}
    </Field>
  );
}

/** A private key. Hidden like a password, because it is pasted and not read. */
export function KeyField() {
  return (
    <Field
      label="Private key"
      hint="64 letters and digits, with or without 0x in front."
      error={useFieldError('privateKey')}
    >
      {(control) => (
        <PasswordInput name="privateKey" className="font-mono" {...SECRET} {...control} />
      )}
    </Field>
  );
}

/** The address of a server. It often holds a personal key, but people have to see what they type. */
export function ServerField({
  hint = 'It starts with https://. A node on this computer can use http://localhost.',
}: Pick<TextProps, 'hint'>) {
  return <TextField name="server" label="Server address" hint={hint} inputMode="url" {...SECRET} />;
}

/** A new password, typed twice. */
export function NewPasswordFields() {
  return (
    <>
      <PasswordField
        name="newPassword"
        label="New password"
        hint={`At least ${String(LIMITS.passwordLength)} characters. Four random words work well.`}
        isNew
      />
      <PasswordField name="repeat" label="Same password again" isNew />
    </>
  );
}

/** Reads the two fields above. A typing mistake here would lock the user out. */
export function readNewPassword(field: (name: string) => string): string {
  const password = field('newPassword');
  if (Array.from(password).length < LIMITS.passwordLength) {
    throw new FieldError(
      'newPassword',
      `Use at least ${String(LIMITS.passwordLength)} characters.`,
    );
  }
  if (field('repeat') !== password) {
    throw new FieldError('repeat', 'The two passwords are not the same.');
  }
  return password;
}
