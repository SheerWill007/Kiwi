import { Notice } from '@kiwi-wallet/ui';
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';

import { LIMITS, type Network } from '../../protocol.ts';
import { send } from '../client.ts';
import { ServerField, TextField } from '../fields.tsx';
import { FieldError, Form, Submit } from '../Form.tsx';
import { Screen } from '../layout.tsx';
import { hostOf } from '../network.tsx';
import { request, useOpenWallet } from '../wallet.ts';
import { useNetworkAt } from './Networks.tsx';

/** Asks the server for its chain ID, so that nobody has to type one and get it wrong. */
export function AddNetwork() {
  const { networks } = useOpenWallet();
  const [found, setFound] = useState<{ server: string; chainId: number }>();
  if (found) return <NameNetwork {...found} />;
  return (
    <Screen
      title="Add a network"
      back="/networks"
      intro="Kiwi works with networks that are compatible with Ethereum. Their documentation lists the address of a server, often called RPC URL."
    >
      <Form
        onSubmit={async (field) => {
          const server = field('server');
          const chainId = await send('identifyServer', { server });
          const existing = networks.find((network) => network.chainId === chainId);
          if (existing) {
            throw new FieldError(
              'server',
              `This server is on ${existing.name}, which Kiwi already has. To use it there, open ${existing.name} in the list of networks.`,
            );
          }
          setFound({ server, chainId });
        }}
      >
        <ServerField />
        <Submit busy="Asking the server…">Continue</Submit>
      </Form>
    </Screen>
  );
}

function NameNetwork({ server, chainId }: { readonly server: string; readonly chainId: number }) {
  const navigate = useNavigate();
  return (
    <Screen
      title="Name this network"
      back="/networks"
      intro={`${hostOf(server)} is on chain ID ${String(chainId)}. Check that this is the network you want.`}
    >
      <Form
        onSubmit={async (field) => {
          const [name, symbol] = [field('name'), field('symbol')];
          await request('addNetwork', { chainId, server, name, symbol });
          await navigate('/');
        }}
      >
        <TextField name="name" label="Name" maxLength={LIMITS.networkNameLength} />
        <TextField
          name="symbol"
          label="Currency"
          hint="The short name of what pays the fees there, such as ETH."
          maxLength={LIMITS.symbolLength}
          spellCheck={false}
          autoCapitalize="characters"
        />
        <Notice>
          Anybody can run a network, and what it shows can be made up. Add only networks you trust.
        </Notice>
        <Submit busy="Adding…">Add network</Submit>
      </Form>
    </Screen>
  );
}

export function OwnServer() {
  const { network, path } = useNetworkAt();
  return network ? <ChooseServer network={network} path={path} /> : <Navigate to="/networks" />;
}

function ChooseServer({ network, path }: { readonly network: Network; readonly path: string }) {
  const navigate = useNavigate();
  const { networks } = useOpenWallet();
  const { chainId, name } = network;
  return (
    <Screen
      title={`Your server for ${name}`}
      windowTitle="Your server"
      back={path}
      intro="Kiwi then asks only this server, and the public ones no longer see your accounts."
    >
      <Form
        onSubmit={async (field) => {
          const server = field('server');
          const real = await send('identifyServer', { server });
          if (real !== chainId) {
            const other = networks.find((one) => one.chainId === real)?.name;
            const place = other ?? `chain ID ${String(real)}`;
            throw new FieldError('server', `This server is on ${place}, not on ${name}.`);
          }
          await request('setServer', { chainId, server });
          await navigate(path);
        }}
      >
        <ServerField />
        <Submit busy="Asking the server…">Use this server</Submit>
      </Form>
    </Screen>
  );
}
