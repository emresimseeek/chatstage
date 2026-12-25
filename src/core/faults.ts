// Runtime fault injection switches controlled via /_sim/faults.
import { GraphError } from './errors.ts';

export interface FaultRule {
  id: string;
  enabled: boolean;
  pathPrefix?: string;
  objectId?: string;
  errorCode?: number;
  errorSubcode?: number;
  httpStatus?: number;
  message?: string;
  delayMs?: number;
  dropWebhook?: boolean;
  remaining?: number;
}

export interface FaultState {
  rules: FaultRule[];
  restrictedAccountIds: string[];
}

export class FaultManager {
  #rules: FaultRule[] = [];
  #restrictedAccounts = new Set<string>();
  #nextRuleId = 1;

  getState(): FaultState {
    return {
      rules: this.#rules.map((r) => ({ ...r })),
      restrictedAccountIds: [...this.#restrictedAccounts],
    };
  }

  setState(next: Partial<FaultState>): FaultState {
    if (next.rules !== undefined) {
      this.#rules = next.rules.map((rule) => ({
        ...rule,
        id: rule.id || `fault-${this.#nextRuleId++}`,
      }));
    }
    if (next.restrictedAccountIds !== undefined) {
      this.#restrictedAccounts = new Set(next.restrictedAccountIds);
    }
    return this.getState();
  }

  addRule(rule: Omit<FaultRule, 'id'> & { id?: string }): FaultRule {
    const entry: FaultRule = {
      ...rule,
      id: rule.id ?? `fault-${this.#nextRuleId++}`,
    };
    this.#rules.push(entry);
    return { ...entry };
  }

  removeRule(id: string): boolean {
    const idx = this.#rules.findIndex((r) => r.id === id);
    if (idx < 0) return false;
    this.#rules.splice(idx, 1);
    return true;
  }

  restrictAccount(accountId: string, restricted: boolean): void {
    if (restricted) {
      this.#restrictedAccounts.add(accountId);
    } else {
      this.#restrictedAccounts.delete(accountId);
    }
  }

  isAccountRestricted(accountId: string): boolean {
    return this.#restrictedAccounts.has(accountId);
  }

  matchRequest(path: string, objectId?: string): FaultRule | undefined {
    for (const rule of this.#rules) {
      if (!rule.enabled || rule.dropWebhook) continue;
      if (rule.remaining !== undefined && rule.remaining <= 0) continue;
      if (rule.pathPrefix && !path.startsWith(rule.pathPrefix)) continue;
      if (rule.objectId && rule.objectId !== objectId) continue;
      if (rule.remaining !== undefined) {
        rule.remaining -= 1;
      }
      return rule;
    }
    return undefined;
  }

  shouldDropWebhook(objectId: string, field: string): boolean {
    for (const rule of this.#rules) {
      if (!rule.enabled || !rule.dropWebhook) continue;
      if (rule.remaining !== undefined && rule.remaining <= 0) continue;
      if (rule.objectId && rule.objectId !== objectId) continue;
      if (rule.pathPrefix && !field.startsWith(rule.pathPrefix)) continue;
      if (rule.remaining !== undefined) {
        rule.remaining -= 1;
      }
      return true;
    }
    return false;
  }

  toGraphError(rule: FaultRule): GraphError {
    return new GraphError({
      status: rule.httpStatus ?? 500,
      code: rule.errorCode ?? 1,
      subcode: rule.errorSubcode,
      type: 'OAuthException',
      message: rule.message ?? `Simulated fault (${rule.id})`,
      isTransient: (rule.httpStatus ?? 500) >= 500 || (rule.httpStatus ?? 500) === 429,
    });
  }

  clear(): void {
    this.#rules = [];
    this.#restrictedAccounts.clear();
  }
}
