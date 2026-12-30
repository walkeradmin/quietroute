// Every destination the wallet may contact. Nothing else is reachable.
const testnet = ['https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545', 'https://bsc-testnet.drpc.org'];
const flow = (id, purpose, endpoints = testnet) => ({ id, purpose, via: 'mixnet', endpoints });
export const ECHO = 'https://api.ipify.org';
export const flows = [
  flow('chain', 'Check that the node is on BNB testnet'),
  flow('balance', 'Read the BNB balance of your address'),
  flow('token', 'Read token details and balances'),
  flow('fees', 'Get the nonce, gas price and gas estimate'),
  flow('sponsor', 'Ask the BNB Chain gas sponsor to pay the fee, and submit sponsored transactions', ['https://bsc-megafuel-testnet.nodereal.io']),
  flow('send', 'Submit a signed transaction'),
  flow('receipt', 'Wait for confirmation'),
  flow('price', 'Read the BNB price from the on-chain feed on BNB Smart Chain mainnet', ['https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.bnbchain.org', 'https://bsc.drpc.org']),
  flow('echo', 'Check which IP address the outside world sees', [ECHO]),
];
