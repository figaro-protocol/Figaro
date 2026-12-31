// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Script.sol";
import {AnvilAccounts} from "./AnvilAccounts.sol";

interface IMockERC20 {
    function mint(address to, uint256 amount) external;
}

contract MintTokensScript is Script {
    /// @dev anvil[0..9] are minted to.
    uint256 internal constant MINTED = 10;

    function run() external {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address tokenAddress = vm.envAddress("TOKEN_ADDRESS");

        vm.startBroadcast(deployerPrivateKey);

        IMockERC20 token = IMockERC20(tokenAddress);

        // Mint 100,000 TEST tokens to each of the first 10 Anvil accounts
        address[20] memory accounts = AnvilAccounts.first20(vm);

        uint256 mintAmount = 100_000 ether; // 100,000 tokens per account

        for (uint256 i = 0; i < MINTED; i++) {
            token.mint(accounts[i], mintAmount);
            console.log("Minted", mintAmount / 1e18, "TEST to:", accounts[i]);
        }

        vm.stopBroadcast();

        console.log("");
        console.log("Total minted:", (mintAmount * MINTED) / 1e18, "TEST");
    }
}
