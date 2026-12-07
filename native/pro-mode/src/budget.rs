use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PromptLocale {
    Zh,
    En,
}

impl PromptLocale {
    pub fn detect(text: &str) -> Self {
        if text.chars().any(is_cjk_char) {
            PromptLocale::Zh
        } else {
            PromptLocale::En
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "zh" | "zh-cn" | "zh-hans" | "zh-tw" | "zh-hant" | "cn" | "chinese" => {
                Some(PromptLocale::Zh)
            }
            "en" | "en-us" | "en-gb" | "english" => Some(PromptLocale::En),
            _ => None,
        }
    }
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x3000..=0x303F
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2EBEF
    )
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub cache_read_input_tokens: u64,
    pub cache_creation_input_tokens: u64,
}

impl ProUsage {
    pub fn total_tokens(&self) -> u64 {
        self.input_tokens + self.output_tokens
    }

    pub fn merge(&mut self, other: ProUsage) {
        self.input_tokens += other.input_tokens;
        self.output_tokens += other.output_tokens;
        self.reasoning_tokens += other.reasoning_tokens;
        self.cache_read_input_tokens += other.cache_read_input_tokens;
        self.cache_creation_input_tokens += other.cache_creation_input_tokens;
    }
}

#[derive(Clone, Debug, Default)]
pub struct BudgetLimits {
    pub total_token_budget: Option<u64>,
    pub max_cost_usd: Option<f64>,
    pub max_explore_ms: f64,
}

#[derive(Clone, Debug)]
pub struct BudgetLedger {
    limits: BudgetLimits,
    consumed: ProUsage,
    estimated_cost_usd: f64,
    spawned_routes: usize,
}

impl BudgetLedger {
    pub fn new(limits: BudgetLimits, initial_routes: usize) -> Self {
        Self {
            limits,
            consumed: ProUsage::default(),
            estimated_cost_usd: 0.0,
            spawned_routes: initial_routes,
        }
    }

    pub fn record_usage(&mut self, model: &str, delta: ProUsage) {
        if delta == ProUsage::default() {
            return;
        }
        self.consumed.merge(delta);
        self.estimated_cost_usd += estimate_usage_cost_usd(model, delta);
    }

    pub fn record_route_spawned(&mut self) {
        self.spawned_routes += 1;
    }

    pub fn token_utilization(&self) -> Option<f64> {
        self.limits.total_token_budget.map(|cap| {
            if cap == 0 {
                1.0
            } else {
                self.consumed.total_tokens() as f64 / cap as f64
            }
        })
    }

    pub fn cost_utilization(&self) -> Option<f64> {
        self.limits.max_cost_usd.map(|cap| {
            if cap <= 0.0 {
                1.0
            } else {
                self.estimated_cost_usd / cap
            }
        })
    }

    pub fn exhaustion_reason(&self, elapsed_ms: f64) -> Option<&'static str> {
        if elapsed_ms >= self.limits.max_explore_ms {
            return Some("explore_budget_reached");
        }
        if let Some(cap) = self.limits.total_token_budget
            && self.consumed.total_tokens() >= cap
        {
            return Some("token_budget_reached");
        }
        if let Some(cap) = self.limits.max_cost_usd
            && self.estimated_cost_usd >= cap
        {
            return Some("cost_budget_reached");
        }
        None
    }

    pub fn has_headroom_for_spawn(&self, elapsed_ms: f64) -> bool {
        if self.exhaustion_reason(elapsed_ms).is_some() {
            return false;
        }
        if self.limits.max_explore_ms > 0.0 && elapsed_ms >= self.limits.max_explore_ms * 0.80 {
            return false;
        }
        if let Some(util) = self.token_utilization()
            && util >= 0.80
        {
            return false;
        }
        if let Some(util) = self.cost_utilization()
            && util >= 0.80
        {
            return false;
        }
        true
    }
}

pub fn default_model_pricing_per_1m(model: &str) -> (f64, f64) {
    let lower = model.to_ascii_lowercase();
    if lower.contains("opus") {
        (15.0, 75.0)
    } else if lower.contains("sonnet") {
        (3.0, 15.0)
    } else if lower.contains("haiku") || lower.contains("mini") || lower.contains("flash") {
        (0.25, 1.25)
    } else if lower.contains("deepseek") {
        (0.55, 2.19)
    } else if lower.contains("gpt-5") || lower.contains("o3") || lower.contains("o1") {
        (5.0, 20.0)
    } else {
        (2.5, 10.0)
    }
}

pub fn estimate_usage_cost_usd(model: &str, usage: ProUsage) -> f64 {
    let (in_rate, out_rate) = default_model_pricing_per_1m(model);
    let cached_read_rate = 0.25;
    let cache_write_rate = 1.25;
    let uncached_in = usage
        .input_tokens
        .saturating_sub(usage.cache_read_input_tokens)
        .saturating_sub(usage.cache_creation_input_tokens);
    let input_cost = (uncached_in as f64 * in_rate
        + usage.cache_read_input_tokens as f64 * in_rate * cached_read_rate
        + usage.cache_creation_input_tokens as f64 * in_rate * cache_write_rate)
        / 1_000_000.0;
    let output_cost = usage.output_tokens as f64 * out_rate / 1_000_000.0;
    input_cost + output_cost
}
