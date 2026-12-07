use alloy_primitives::{keccak256, Address, B256, U256};

#[derive(Debug, Clone)]
pub struct MerkleElement {
    pub miner: Address,
    pub amount: U256,
}

#[derive(Debug, Clone)]
pub struct MerkleLeaf {
    pub miner: Address,
    pub amount: U256,
    pub hash: B256,
}

#[derive(Debug, Clone)]
pub struct MerkleTree {
    pub leaves: Vec<MerkleLeaf>,
    pub layers: Vec<Vec<B256>>,
    pub root: B256,
}

/// Double leaf hashing matching OpenZeppelin / XBUXPoolVaultV2.sol / merkle.js:
/// keccak256(bytes.concat(keccak256(abi.encode(miner, amountWei))))
pub fn hash_leaf(miner: Address, amount_wei: U256) -> B256 {
    let mut abi_buf = [0u8; 64];
    abi_buf[12..32].copy_from_slice(miner.as_slice());
    abi_buf[32..64].copy_from_slice(&amount_wei.to_be_bytes::<32>());
    let inner = keccak256(abi_buf);
    keccak256(inner.as_slice())
}

/// Sorted pair hash matching merkle.js hashPair() & OpenZeppelin MerkleProof._hashPair:
/// keccak256(min(a, b) || max(a, b))
pub fn hash_pair(a: B256, b: B256) -> B256 {
    let mut buf = [0u8; 64];
    if a.as_slice() < b.as_slice() {
        buf[0..32].copy_from_slice(a.as_slice());
        buf[32..64].copy_from_slice(b.as_slice());
    } else {
        buf[0..32].copy_from_slice(b.as_slice());
        buf[32..64].copy_from_slice(a.as_slice());
    }
    keccak256(buf)
}

impl MerkleTree {
    pub fn new(elements: Vec<MerkleElement>) -> Self {
        let leaves: Vec<MerkleLeaf> = elements
            .into_iter()
            .map(|e| MerkleLeaf {
                miner: e.miner,
                amount: e.amount,
                hash: hash_leaf(e.miner, e.amount),
            })
            .collect();

        if leaves.is_empty() {
            return Self {
                leaves,
                layers: Vec::new(),
                root: B256::ZERO,
            };
        }

        if leaves.len() == 1 {
            let root = leaves[0].hash;
            return Self {
                leaves,
                layers: vec![vec![root]],
                root,
            };
        }

        let mut layers: Vec<Vec<B256>> = Vec::new();
        let mut current_layer: Vec<B256> = leaves.iter().map(|l| l.hash).collect();
        layers.push(current_layer.clone());

        while current_layer.len() > 1 {
            let mut next_layer = Vec::with_capacity((current_layer.len() + 1) / 2);
            let mut i = 0;
            while i < current_layer.len() {
                if i + 1 < current_layer.len() {
                    next_layer.push(hash_pair(current_layer[i], current_layer[i + 1]));
                } else {
                    // Odd element promoted unchanged, matching merkle.js line 60
                    next_layer.push(current_layer[i]);
                }
                i += 2;
            }
            layers.push(next_layer.clone());
            current_layer = next_layer;
        }

        let root = current_layer[0];
        Self {
            leaves,
            layers,
            root,
        }
    }

    pub fn get_proof(&self, index: usize) -> Result<Vec<B256>, String> {
        if index >= self.leaves.len() {
            return Err(format!("Index out of bounds: {}", index));
        }
        if self.leaves.len() == 1 {
            return Ok(Vec::new());
        }

        let mut proof = Vec::new();
        let mut current_index = index;
        for layer in &self.layers[..self.layers.len() - 1] {
            let is_right = current_index % 2 == 1;
            let sibling_index = if is_right {
                current_index - 1
            } else {
                current_index + 1
            };
            if sibling_index < layer.len() {
                proof.push(layer[sibling_index]);
            }
            current_index /= 2;
        }
        Ok(proof)
    }

    pub fn get_proof_for_miner(&self, miner: Address) -> Option<(Vec<B256>, U256, Address, B256)> {
        let index = self.leaves.iter().position(|l| l.miner == miner)?;
        let proof = self.get_proof(index).ok()?;
        let leaf = &self.leaves[index];
        Some((proof, leaf.amount, leaf.miner, leaf.hash))
    }

    #[allow(dead_code)]
    pub fn verify_proof(proof: &[B256], root: B256, miner: Address, amount: U256) -> bool {
        let mut computed = hash_leaf(miner, amount);
        for &sibling in proof {
            computed = hash_pair(computed, sibling);
        }
        computed == root
    }
}
