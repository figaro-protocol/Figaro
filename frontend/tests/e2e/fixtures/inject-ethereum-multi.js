/**
 * Playwright addInitScript: multi-account EIP-1193 provider for Anvil.
 *
 * Extends inject-ethereum.js with dynamic account switching.  Tests can call
 *   window.__FIGARO_SWITCH_ACCOUNT__('0xADDRESS')
 * to change the active wallet between operations.  wagmi is notified via the
 * EIP-1193 `accountsChanged` event so it re-reads the address without a full reload.
 *
 * Standard Anvil test accounts (derived from test mnemonic):
 *   [0] 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266  ← buyer (default)
 *   [1] 0x70997970C51812dc3A010C7d01b50e0d17dc79C8  ← seller1
 *   [2] 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC  ← seller2
 *   [3] 0x90F79bf6EB2c4f870365E785982E1f101E93b906  ← seller3
 *   [4] 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65  ← seller4
 *
 * All accounts are unlocked on Anvil so eth_sendTransaction works without
 * private-key handling in the browser.
 */
(function () {
    'use strict';

    // The chain this wallet speaks for. Anvil by default; a spec that drives a
    // PUBLIC network (the Sepolia smoke) sets `window.__FIGARO_E2E_CHAIN__`
    // in an earlier addInitScript — { chainIdHex, networkVersion, rpcUrl,
    // defaultAccount } — and pairs it with the local-key signer bridge below
    // (no unlocked accounts exist off Anvil).
    var CHAIN_CFG = window.__FIGARO_E2E_CHAIN__ || {};
    let ACCOUNT = CHAIN_CFG.defaultAccount || '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
    const CHAIN_ID_HEX = CHAIN_CFG.chainIdHex || '0x7a69'; // 31337 decimal
    const NETWORK_VERSION = CHAIN_CFG.networkVersion || '31337';
    // Direct node URL — NOT the dev server's '/rpc' proxy: the e2e webServer
    // is a production build (no rewrites), and the prod CSP already allows
    // connect-src http://127.0.0.1:*. Anvil answers CORS with allow-origin *.
    const RPC_URL = CHAIN_CFG.rpcUrl || 'http://127.0.0.1:8545';

    let _reqId = 1;

    // The page cannot import the app's safeJson, so the reviver is inlined:
    // it drops the keys `strippingReviver` (@figaro-protocol/sdk) drops, and a
    // body that is not JSON still throws, as `.json()` did.
    const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    function strippingReviver(key, value) {
        return DANGEROUS_KEYS.has(key) ? undefined : value;
    }

    async function rpcCall(method, params) {
        const response = await fetch(RPC_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: _reqId++,
                method: method,
                params: params || [],
            }),
        });
        const data = JSON.parse(await response.text(), strippingReviver);
        if (data.error) {
            const err = new Error(data.error.message || 'RPC error');
            err.code = data.error.code;
            throw err;
        }
        return data.result;
    }

    const _listeners = {};

    const provider = {
        isMetaMask: true,
        isConnected: function () { return true; },
        get selectedAddress() { return ACCOUNT; },
        chainId: CHAIN_ID_HEX,
        networkVersion: NETWORK_VERSION,

        request: async function (args) {
            const method = args.method;
            const params = args.params;

            if (method === 'eth_accounts' || method === 'eth_requestAccounts') {
                return [ACCOUNT];
            }
            if (method === 'eth_chainId') return CHAIN_ID_HEX;
            if (method === 'net_version') return NETWORK_VERSION;
            if (method === 'wallet_switchEthereumChain') {
                const targetChain = params && params[0] && params[0].chainId;
                if (targetChain) {
                    const targetId = parseInt(targetChain, 16);
                    if (targetId !== parseInt(CHAIN_ID_HEX, 16)) {
                        throw Object.assign(
                            new Error('wallet_switchEthereumChain: unsupported chain ' + targetChain),
                            { code: 4902 }
                        );
                    }
                }
                (_listeners['chainChanged'] || []).forEach(function (h) { h(CHAIN_ID_HEX); });
                return null;
            }
            if (method === 'wallet_addEthereumChain') return null;
            if (method === 'wallet_getPermissions' || method === 'wallet_requestPermissions') {
                return [{ parentCapability: 'eth_accounts' }];
            }
            // Local-key signer bridge, for keys anvil does not hold: the
            // real-transport smokes (anvil's junk-mnemonic wallets are
            // globally shared identities on public networks such as XMTP dev)
            // and the devnet specs that act as wallets of their own. The spec
            // exposes a node-side signer (context.exposeFunction
            // '__FIGARO_LOCAL_SIGN__') and announces its addresses in
            // '__FIGARO_LOCAL_ACCOUNTS__' (lowercase); any other address
            // signs through the node.
            var localSign = window.__FIGARO_LOCAL_SIGN__;
            var localAccounts = window.__FIGARO_LOCAL_ACCOUNTS__;
            if (typeof localSign === 'function' && Array.isArray(localAccounts)) {
                var signerAddr = null;
                if (method === 'personal_sign') {
                    signerAddr = params && params[1];
                } else if (method === 'eth_sign' || method === 'eth_signTypedData' || method === 'eth_signTypedData_v4') {
                    signerAddr = params && params[0];
                } else if (method === 'eth_sendTransaction' || method === 'wallet_requestExecutionPermissions') {
                    signerAddr = params && params[0] && params[0].from;
                } else if (method === 'wallet_getSupportedExecutionPermissions') {
                    signerAddr = ACCOUNT;
                }
                if (signerAddr && localAccounts.indexOf(String(signerAddr).toLowerCase()) !== -1) {
                    return localSign(method, params);
                }
            }
            return rpcCall(method, params);
        },

        on: function (event, handler) {
            if (!_listeners[event]) _listeners[event] = [];
            _listeners[event].push(handler);
        },
        removeListener: function (event, handler) {
            if (_listeners[event]) {
                _listeners[event] = _listeners[event].filter(function (h) { return h !== handler; });
            }
        },
        off: function (event, handler) { this.removeListener(event, handler); },
        emit: function (event) {
            var args = Array.prototype.slice.call(arguments, 1);
            (_listeners[event] || []).forEach(function (h) { h.apply(null, args); });
        },
    };

    window.ethereum = provider;

    // EIP-6963 announcement
    var providerDetail = Object.freeze({
        info: Object.freeze({ rdns: 'io.metamask', name: 'Anvil Test Wallet', icon: '', uuid: 'e2e-anvil-test' }),
        provider: provider,
    });
    function announceProvider() {
        window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: providerDetail }));
    }
    window.addEventListener('eip6963:requestProvider', announceProvider);
    announceProvider();

    /**
     * Switch the active account.  wagmi subscribes to 'accountsChanged' so it
     * should pick up the new address without a full page reload.
     *
     * @param {string} address  Checksummed address (e.g. from ANVIL_ACCOUNTS)
     */
    window.__FIGARO_SWITCH_ACCOUNT__ = function (address) {
        ACCOUNT = address;
        (_listeners['accountsChanged'] || []).forEach(function (h) { h([address]); });
        // Re-announce EIP-6963 so wagmi's injected connector sees the new account
        announceProvider();
    };

    /**
     * Return the currently active account address.
     */
    window.__FIGARO_GET_ACCOUNT__ = function () {
        return ACCOUNT;
    };
})();
