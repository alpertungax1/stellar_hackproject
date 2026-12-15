#![no_std]
#![cfg_attr(not(target_arch = "wasm32"), allow(clippy::needless_borrows_for_generic_args))]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype,
    token::TokenClient, xdr::ToXdr, Address, Bytes, BytesN, Env, MuxedAddress, Symbol,
};

contractmeta!(key = "binver", val = "1.0.0");
contractmeta!(
    key = "project",
    val = "OrbitGuard CAP-84 Muxed Clearinghouse & MPP Channels"
);

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;
const MIN_CHANNEL_DURATION_SECS: u64 = 60;
const MAX_CHANNEL_DURATION_SECS: u64 = 30 * 86_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ClearingError {
    NotInitialized = 1,
    Unauthorized = 2,
    InvalidAmount = 3,
    MerchantNotRegistered = 4,
    SubAccountAlreadyBound = 5,
    SubAccountNotBound = 6,
    InsufficientSubAccountBalance = 7,
    ChannelNotFound = 8,
    ChannelNotOpen = 9,
    AmountExceedsDeposit = 10,
    NonMonotonicCommitment = 11,
    ChannelNotExpired = 12,
    InvalidDuration = 13,
    MathOverflow = 14,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum ChannelStatus {
    Open = 0,
    Closed = 1,
    Expired = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubAccountBinding {
    pub merchant: Address,
    pub label: Symbol,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentReceipt {
    pub receipt_id: u64,
    pub payer: Address,
    pub merchant: Address,
    pub token: Address,
    pub to_muxed_id: u64,
    pub amount: i128,
    pub invoice_ref: Symbol,
    pub settled_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MppChannel {
    pub channel_id: u64,
    pub payer: Address,
    pub merchant: Address,
    pub token: Address,
    pub subaccount_id: u64,
    pub commitment_key: BytesN<32>,
    pub deposit: i128,
    pub settled_amount: i128,
    pub expires_at: u64,
    pub status: ChannelStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionSettlement {
    pub channel_id: u64,
    pub delta_paid: i128,
    pub total_settled: i128,
    pub refunded_to_payer: i128,
    pub closed: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClearingStats {
    pub receipt_count: u64,
    pub channel_count: u64,
    pub total_settled_units: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum ClearingDataKey {
    Admin,
    ReceiptCount,
    ChannelCount,
    TotalVolume,
    MerchantPayout(Address),
    SubAccount(u64),
    SubBalance(Address, Address, u64), // (merchant, token, subaccount_id)
    Receipt(u64),
    Channel(u64),
}

#[contractevent]
pub struct MuxedSettlementEvent {
    #[topic]
    pub merchant: Address,
    #[topic]
    pub payer: Address,
    pub token: Address,
    pub to_muxed_id: u64,
    pub amount: i128,
    pub invoice_ref: Symbol,
}

#[contractevent]
pub struct SessionOpenedEvent {
    #[topic]
    pub channel_id: u64,
    #[topic]
    pub payer: Address,
    #[topic]
    pub merchant: Address,
    pub deposit: i128,
    pub subaccount_id: u64,
}

#[contractevent]
pub struct SessionSettledEvent {
    #[topic]
    pub channel_id: u64,
    #[topic]
    pub merchant: Address,
    pub delta_paid: i128,
    pub refunded: i128,
    pub closed: bool,
}

#[contract]
pub struct OrbitClearinghouse;

#[contractimpl]
impl OrbitClearinghouse {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&ClearingDataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&ClearingDataKey::ReceiptCount, &0_u64);
        env.storage()
            .instance()
            .set(&ClearingDataKey::ChannelCount, &0_u64);
        env.storage()
            .instance()
            .set(&ClearingDataKey::TotalVolume, &0_i128);
        extend_instance(&env);
    }

    pub fn register_merchant(
        env: Env,
        merchant: Address,
        payout_address: Address,
    ) -> Result<(), ClearingError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&ClearingDataKey::Admin)
            .ok_or(ClearingError::NotInitialized)?;
        admin.require_auth();

        let key = ClearingDataKey::MerchantPayout(merchant);
        env.storage().persistent().set(&key, &payout_address);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);
        Ok(())
    }

    pub fn bind_subaccount(
        env: Env,
        merchant: Address,
        subaccount_id: u64,
        label: Symbol,
    ) -> Result<(), ClearingError> {
        merchant.require_auth();
        if subaccount_id == 0 {
            return Err(ClearingError::InvalidAmount);
        }
        if !env
            .storage()
            .persistent()
            .has(&ClearingDataKey::MerchantPayout(merchant.clone()))
        {
            return Err(ClearingError::MerchantNotRegistered);
        }
        let key = ClearingDataKey::SubAccount(subaccount_id);
        if env.storage().persistent().has(&key) {
            return Err(ClearingError::SubAccountAlreadyBound);
        }

        let binding = SubAccountBinding {
            merchant,
            label,
            created_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &binding);
        env.storage()
            .persistent()
            .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);
        Ok(())
    }

    pub fn resolve_subaccount(env: Env, subaccount_id: u64) -> Option<Address> {
        let binding: SubAccountBinding = env
            .storage()
            .persistent()
            .get(&ClearingDataKey::SubAccount(subaccount_id))?;
        Some(binding.merchant)
    }

    pub fn get_subaccount_binding(env: Env, subaccount_id: u64) -> Option<SubAccountBinding> {
        env.storage()
            .persistent()
            .get(&ClearingDataKey::SubAccount(subaccount_id))
    }

    pub fn pay_muxed(
        env: Env,
        payer: Address,
        token: Address,
        destination: MuxedAddress,
        amount: i128,
        invoice_ref: Symbol,
    ) -> Result<PaymentReceipt, ClearingError> {
        payer.require_auth();
        if amount <= 0 {
            return Err(ClearingError::InvalidAmount);
        }

        let dest_addr = destination.address();
        let (merchant, to_muxed_id) = if dest_addr == env.current_contract_address() {
            let sub_id = destination.id().ok_or(ClearingError::SubAccountNotBound)?;
            let binding: SubAccountBinding = env
                .storage()
                .persistent()
                .get(&ClearingDataKey::SubAccount(sub_id))
                .ok_or(ClearingError::SubAccountNotBound)?;
            (binding.merchant, sub_id)
        } else {
            if !env
                .storage()
                .persistent()
                .has(&ClearingDataKey::MerchantPayout(dest_addr.clone()))
            {
                return Err(ClearingError::MerchantNotRegistered);
            }
            (dest_addr, destination.id().unwrap_or(0))
        };

        let token_client = TokenClient::new(&env, &token);
        token_client.transfer(&payer, &env.current_contract_address(), &amount);

        credit_subaccount(&env, &merchant, &token, to_muxed_id, amount)?;
        bump_total_volume(&env, amount)?;

        let receipt_id: u64 = env
            .storage()
            .instance()
            .get(&ClearingDataKey::ReceiptCount)
            .unwrap_or(0_u64)
            .checked_add(1)
            .ok_or(ClearingError::MathOverflow)?;
        env.storage()
            .instance()
            .set(&ClearingDataKey::ReceiptCount, &receipt_id);

        let receipt = PaymentReceipt {
            receipt_id,
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token.clone(),
            to_muxed_id,
            amount,
            invoice_ref: invoice_ref.clone(),
            settled_at: env.ledger().timestamp(),
        };
        let r_key = ClearingDataKey::Receipt(receipt_id);
        env.storage().persistent().set(&r_key, &receipt);
        env.storage()
            .persistent()
            .extend_ttl(&r_key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        MuxedSettlementEvent {
            merchant,
            payer,
            token,
            to_muxed_id,
            amount,
            invoice_ref,
        }
        .publish(&env);

        Ok(receipt)
    }

    pub fn withdraw_subaccount(
        env: Env,
        merchant: Address,
        token: Address,
        subaccount_id: u64,
        amount: i128,
    ) -> Result<i128, ClearingError> {
        merchant.require_auth();
        if amount <= 0 {
            return Err(ClearingError::InvalidAmount);
        }
        let payout_addr: Address = env
            .storage()
            .persistent()
            .get(&ClearingDataKey::MerchantPayout(merchant.clone()))
            .ok_or(ClearingError::MerchantNotRegistered)?;

        let bal_key = ClearingDataKey::SubBalance(merchant, token.clone(), subaccount_id);
        let current: i128 = env.storage().persistent().get(&bal_key).unwrap_or(0);
        if current < amount {
            return Err(ClearingError::InsufficientSubAccountBalance);
        }
        let remaining = current - amount;
        env.storage().persistent().set(&bal_key, &remaining);
        env.storage()
            .persistent()
            .extend_ttl(&bal_key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        let token_client = TokenClient::new(&env, &token);
        token_client.transfer(&env.current_contract_address(), &payout_addr, &amount);

        Ok(remaining)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn open_session(
        env: Env,
        payer: Address,
        merchant: Address,
        token: Address,
        subaccount_id: u64,
        commitment_key: BytesN<32>,
        deposit: i128,
        duration_secs: u64,
    ) -> Result<u64, ClearingError> {
        payer.require_auth();
        if deposit <= 0 {
            return Err(ClearingError::InvalidAmount);
        }
        if !(MIN_CHANNEL_DURATION_SECS..=MAX_CHANNEL_DURATION_SECS).contains(&duration_secs) {
            return Err(ClearingError::InvalidDuration);
        }
        if !env
            .storage()
            .persistent()
            .has(&ClearingDataKey::MerchantPayout(merchant.clone()))
        {
            return Err(ClearingError::MerchantNotRegistered);
        }
        if subaccount_id != 0 {
            if let Some(binding) = env
                .storage()
                .persistent()
                .get::<_, SubAccountBinding>(&ClearingDataKey::SubAccount(subaccount_id))
            {
                if binding.merchant != merchant {
                    return Err(ClearingError::SubAccountAlreadyBound);
                }
            }
        }

        let token_client = TokenClient::new(&env, &token);
        token_client.transfer(&payer, &env.current_contract_address(), &deposit);

        let channel_id: u64 = env
            .storage()
            .instance()
            .get(&ClearingDataKey::ChannelCount)
            .unwrap_or(0_u64)
            .checked_add(1)
            .ok_or(ClearingError::MathOverflow)?;
        env.storage()
            .instance()
            .set(&ClearingDataKey::ChannelCount, &channel_id);

        let channel = MppChannel {
            channel_id,
            payer: payer.clone(),
            merchant: merchant.clone(),
            token,
            subaccount_id,
            commitment_key,
            deposit,
            settled_amount: 0,
            expires_at: env.ledger().timestamp().saturating_add(duration_secs),
            status: ChannelStatus::Open,
        };
        let c_key = ClearingDataKey::Channel(channel_id);
        env.storage().persistent().set(&c_key, &channel);
        env.storage()
            .persistent()
            .extend_ttl(&c_key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        SessionOpenedEvent {
            channel_id,
            payer,
            merchant,
            deposit,
            subaccount_id,
        }
        .publish(&env);

        Ok(channel_id)
    }

    pub fn settle_session(
        env: Env,
        caller: Address,
        channel_id: u64,
        cumulative_amount: i128,
        commitment_sig: BytesN<64>,
        close_channel: bool,
    ) -> Result<SessionSettlement, ClearingError> {
        caller.require_auth();
        let c_key = ClearingDataKey::Channel(channel_id);
        let mut channel: MppChannel = env
            .storage()
            .persistent()
            .get(&c_key)
            .ok_or(ClearingError::ChannelNotFound)?;

        let admin: Address = env
            .storage()
            .instance()
            .get(&ClearingDataKey::Admin)
            .ok_or(ClearingError::NotInitialized)?;
        if caller != channel.merchant && caller != admin {
            return Err(ClearingError::Unauthorized);
        }
        if channel.status != ChannelStatus::Open {
            return Err(ClearingError::ChannelNotOpen);
        }
        if cumulative_amount < 0 || cumulative_amount > channel.deposit {
            return Err(ClearingError::AmountExceedsDeposit);
        }
        if cumulative_amount < channel.settled_amount
            || (!close_channel && cumulative_amount == channel.settled_amount)
        {
            return Err(ClearingError::NonMonotonicCommitment);
        }

        // Verify the 76-byte domain-separated ORBIT_MPP_V1 commitment signature.
        let mut msg = Bytes::from_slice(&env, b"ORBIT_MPP_V1");
        msg.append(&env.current_contract_address().to_xdr(&env));
        msg.append(&Bytes::from_array(&env, &channel_id.to_be_bytes()));
        msg.append(&Bytes::from_array(&env, &cumulative_amount.to_be_bytes()));
        env.crypto()
            .ed25519_verify(&channel.commitment_key, &msg, &commitment_sig);

        let delta_paid = cumulative_amount - channel.settled_amount;
        if delta_paid > 0 {
            credit_subaccount(
                &env,
                &channel.merchant,
                &channel.token,
                channel.subaccount_id,
                delta_paid,
            )?;
            bump_total_volume(&env, delta_paid)?;
        }

        channel.settled_amount = cumulative_amount;
        let mut refunded_to_payer = 0_i128;
        if close_channel {
            channel.status = ChannelStatus::Closed;
            refunded_to_payer = channel.deposit - cumulative_amount;
            if refunded_to_payer > 0 {
                let token_client = TokenClient::new(&env, &channel.token);
                token_client.transfer(
                    &env.current_contract_address(),
                    &channel.payer,
                    &refunded_to_payer,
                );
            }
        }

        env.storage().persistent().set(&c_key, &channel);
        env.storage()
            .persistent()
            .extend_ttl(&c_key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        SessionSettledEvent {
            channel_id,
            merchant: channel.merchant,
            delta_paid,
            refunded: refunded_to_payer,
            closed: close_channel,
        }
        .publish(&env);

        Ok(SessionSettlement {
            channel_id,
            delta_paid,
            total_settled: cumulative_amount,
            refunded_to_payer,
            closed: close_channel,
        })
    }

    pub fn reclaim_expired(
        env: Env,
        payer: Address,
        channel_id: u64,
    ) -> Result<i128, ClearingError> {
        payer.require_auth();
        let c_key = ClearingDataKey::Channel(channel_id);
        let mut channel: MppChannel = env
            .storage()
            .persistent()
            .get(&c_key)
            .ok_or(ClearingError::ChannelNotFound)?;

        if payer != channel.payer {
            return Err(ClearingError::Unauthorized);
        }
        if channel.status != ChannelStatus::Open {
            return Err(ClearingError::ChannelNotOpen);
        }
        if env.ledger().timestamp() <= channel.expires_at {
            return Err(ClearingError::ChannelNotExpired);
        }

        let refund = channel.deposit - channel.settled_amount;
        channel.status = ChannelStatus::Expired;
        env.storage().persistent().set(&c_key, &channel);
        env.storage()
            .persistent()
            .extend_ttl(&c_key, BUMP_THRESHOLD, BUMP_TO);
        extend_instance(&env);

        if refund > 0 {
            let token_client = TokenClient::new(&env, &channel.token);
            token_client.transfer(&env.current_contract_address(), &channel.payer, &refund);
        }

        Ok(refund)
    }

    pub fn get_subaccount_balance(
        env: Env,
        merchant: Address,
        token: Address,
        subaccount_id: u64,
    ) -> i128 {
        env.storage()
            .persistent()
            .get(&ClearingDataKey::SubBalance(
                merchant,
                token,
                subaccount_id,
            ))
            .unwrap_or(0)
    }

    pub fn get_channel(env: Env, channel_id: u64) -> Option<MppChannel> {
        env.storage()
            .persistent()
            .get(&ClearingDataKey::Channel(channel_id))
    }

    pub fn get_receipt(env: Env, receipt_id: u64) -> Option<PaymentReceipt> {
        env.storage()
            .persistent()
            .get(&ClearingDataKey::Receipt(receipt_id))
    }

    pub fn get_stats(env: Env) -> ClearingStats {
        ClearingStats {
            receipt_count: env
                .storage()
                .instance()
                .get(&ClearingDataKey::ReceiptCount)
                .unwrap_or(0),
            channel_count: env
                .storage()
                .instance()
                .get(&ClearingDataKey::ChannelCount)
                .unwrap_or(0),
            total_settled_units: env
                .storage()
                .instance()
                .get(&ClearingDataKey::TotalVolume)
                .unwrap_or(0),
        }
    }
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

fn credit_subaccount(
    env: &Env,
    merchant: &Address,
    token: &Address,
    subaccount_id: u64,
    amount: i128,
) -> Result<(), ClearingError> {
    let key = ClearingDataKey::SubBalance(merchant.clone(), token.clone(), subaccount_id);
    let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
    let next = current
        .checked_add(amount)
        .ok_or(ClearingError::MathOverflow)?;
    env.storage().persistent().set(&key, &next);
    env.storage()
        .persistent()
        .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
    Ok(())
}

fn bump_total_volume(env: &Env, delta: i128) -> Result<(), ClearingError> {
    let current: i128 = env
        .storage()
        .instance()
        .get(&ClearingDataKey::TotalVolume)
        .unwrap_or(0);
    let next = current
        .checked_add(delta)
        .ok_or(ClearingError::MathOverflow)?;
    env.storage()
        .instance()
        .set(&ClearingDataKey::TotalVolume, &next);
    Ok(())
}

#[cfg(test)]
mod test;
