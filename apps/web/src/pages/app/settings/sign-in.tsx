import type { MfaSetup, MfaStatus } from '@payvoy/api/contract';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { FormDialog, FormError, NewPassword } from '../../../components/forms';
import { QrCode } from '../../../components/money';
import {
  Badge,
  Button,
  CopyButton,
  Dialog,
  Field,
  Input,
  Load,
  Notice,
  Panel,
  readForm,
} from '../../../components/ui';
import { api, renewSession, saveBlob } from '../../../lib/api';
import { useUser } from '../../../lib/auth';
import { useAction, useApi } from '../../../lib/data';
import { formatDate } from '../../../lib/format';

const Password = ({ name = 'current', label = 'Your password' }: { name?: string; label?: string }) => (
  <Field label={label}>
    {(props) => <Input {...props} name={name} type="password" required autoComplete="current-password" />}
  </Field>
);

const Code = ({ hint }: { hint?: string }) => (
  <Field label="Code from the app" hint={hint}>
    {(props) => (
      <Input
        {...props}
        name="code"
        required
        inputMode="numeric"
        autoComplete="one-time-code"
        className="figures w-40 text-lg tracking-widest"
      />
    )}
  </Field>
);

export function SignIn() {
  const user = useUser();
  return (
    <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
      <TwoStep />
      <ChangePassword email={user.email} />
    </div>
  );
}

function ChangePassword({ email }: { email: string }) {
  // A new key empties the form after it worked.
  const [round, setRound] = useState(0);
  const change = useAction(
    ({ current, password }: Record<string, string>) =>
      renewSession<{ token: string }>('/v1/auth/password', { current, password }),
    {
      done: 'Your password is changed. You are signed out everywhere else.',
      quiet: true,
      onDone: () => setRound(round + 1),
    },
  );
  return (
    <form key={round} onSubmit={(event) => change.mutate(readForm(event))}>
      <Panel title="Password" description={`You sign in as ${email}.`}>
        <div className="space-y-4">
          <Password label="Password now" />
          <NewPassword
            label="New password"
            hint="At least 12 characters. All other devices are signed out."
          />
          <FormError error={change.error} />
          <Button type="submit" variant="secondary" loading={change.isPending}>
            Change the password
          </Button>
        </div>
      </Panel>
    </form>
  );
}

function TwoStep() {
  const status = useApi<MfaStatus>('/v1/auth/mfa');
  const [step, setStep] = useState<'password' | 'off' | null>(null);
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <Panel
      title="Two-step sign-in"
      description="A second proof next to the password: a code from an app on your phone. A stolen password alone then opens nothing."
    >
      <Load query={status}>
        {(data) =>
          data.enabled ? (
            <div className="space-y-4">
              <p className="flex flex-wrap items-center gap-2">
                <Badge tone="ok">On</Badge>
                {data.enabledAt && <span className="text-muted">since {formatDate(data.enabledAt)}</span>}
              </p>
              <p className="text-sm text-muted">
                {data.recoveryCodesLeft} recovery codes left.
                {data.recoveryCodesLeft < 4 && ' Turn two-step sign-in off and on again to get new ones.'}
              </p>
              <Button variant="secondary" size="sm" onClick={() => setStep('off')}>
                Turn off
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <p>
                <Badge tone="warn">Off</Badge>
              </p>
              <Button onClick={() => setStep('password')}>Turn on</Button>
            </div>
          )
        }
      </Load>
      <FormDialog
        open={step === 'password'}
        onClose={() => setStep(null)}
        title="Turn on two-step sign-in"
        submit="Next"
        action={({ current }) => api<MfaSetup>('/v1/auth/mfa/setup', { body: { password: current } })}
        onDone={setSetup}
      >
        <p className="text-sm text-muted">You need an authenticator app on your phone.</p>
        <Password />
      </FormDialog>
      {setup && (
        <FormDialog
          open
          onClose={() => setSetup(null)}
          title="Scan this with the app"
          submit="Turn on"
          action={({ code }) =>
            renewSession<{ token: string; recoveryCodes: string[] }>('/v1/auth/mfa/enable', { code })
          }
          onDone={({ recoveryCodes }) => setCodes(recoveryCodes)}
        >
          <div className="flex flex-wrap items-start gap-5">
            <QrCode
              value={setup.otpauthUrl}
              label="QR code for the authenticator app"
              className="w-44 rounded"
            />
            <div className="min-w-0 flex-1 basis-40 text-sm">
              <p className="text-muted">Or type this in:</p>
              <p className="serial my-1 break-all">{setup.secret}</p>
              <CopyButton value={setup.secret} variant="secondary" size="sm" />
            </div>
          </div>
          <Code hint="Six digits. They change every 30 seconds." />
        </FormDialog>
      )}
      <Dialog open={!!codes} onClose={() => setCodes(null)} title="Your recovery codes">
        {codes && (
          <div className="space-y-4">
            <Notice tone="warn" title="Save them now, they are not shown again">
              Each one replaces the app once, for the day your phone is gone.
            </Notice>
            <ul className="serial grid grid-cols-2 gap-x-6 gap-y-1.5">
              {codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-3">
              <CopyButton value={codes.join('\n')} variant="secondary" size="md" />
              <Button
                variant="secondary"
                onClick={() =>
                  saveBlob(
                    new Blob([`Payvoy recovery codes\n\n${codes.join('\n')}\n`], { type: 'text/plain' }),
                    'payvoy-recovery-codes.txt',
                  )
                }
              >
                <Download className="size-4" aria-hidden /> Save as a file
              </Button>
              <Button onClick={() => setCodes(null)}>I have saved them</Button>
            </div>
          </div>
        )}
      </Dialog>
      <FormDialog
        open={step === 'off'}
        onClose={() => setStep(null)}
        title="Turn off two-step sign-in?"
        submit="Turn off"
        danger
        action={({ current, code }) => api('/v1/auth/mfa/disable', { body: { password: current, code } })}
        done="Two-step sign-in is off."
      >
        <Password />
        <Code hint="Or one of your recovery codes." />
      </FormDialog>
    </Panel>
  );
}
