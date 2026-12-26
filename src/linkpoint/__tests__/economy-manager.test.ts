import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EconomyManager } from '../economy-manager';
import { formatCurrency, formatAmount } from '../currency-formatter';
import { slBridge } from '../sl-bridge';
import { economyService } from '../../services/EconomyService';

describe('EconomyManager Subsystem', () => {
  let economy: EconomyManager;

  beforeEach(() => {
    economyService.setAutoApprove(true);
    economy = new EconomyManager();
    economy.activeAgentId = 'test-agent-uuid-1234';
    economy.transactions = [];
    economy.balance = 500;
  });

  afterEach(() => {
    economyService.setAutoApprove(false);
  });

  it('formats currency dynamic symbols and handles zero-currency mode', () => {
    expect(formatCurrency(1500, 'OS$')).toBe('OS$ 1,500');
    expect(formatCurrency(50, 'D$')).toBe('D$ 50');
    expect(formatCurrency(100, 'L$', true)).toBe('No Currency System');
    expect(formatAmount(2500, 'OS$')).toBe('OS$ 2,500');
  });

  it('updates grid currency and suppresses payments on zero-currency grids', async () => {
    economy.setGridCurrency('OS$', false);
    expect(economy.currencySymbol).toBe('OS$');
    expect(economy.isZeroCurrency).toBe(false);

    economy.setGridCurrency('', true);
    expect(economy.isZeroCurrency).toBe(true);

    await expect(economy.payObject({ targetId: 'obj-123', amount: 50 })).rejects.toThrow(
      'Payments are disabled on zero-currency grids',
    );

    await expect(economy.payAvatar({ targetId: 'avatar-123', amount: 50 })).rejects.toThrow(
      'Payments are disabled on zero-currency grids',
    );
  });

  it('provides standard quick-tip presets', () => {
    const presets = economy.getQuickTipPresets();
    expect(presets).toEqual([5, 10, 50, 100]);
  });

  it('records transaction and maintains 30-day retention window', async () => {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    // Recent transaction (within 30 days)
    const recentTx = {
      id: 'tx-recent-1',
      agentId: 'test-agent-uuid-1234',
      targetId: 'avatar-uuid-1',
      targetName: 'Aimee Resident',
      targetType: 'avatar' as const,
      amount: 50,
      type: 'tip' as const,
      description: 'Tip for DJ set',
      timestamp: now - 5 * dayMs,
      status: 'success' as const,
    };

    // Old transaction (> 30 days old)
    const oldTx = {
      id: 'tx-old-1',
      agentId: 'test-agent-uuid-1234',
      targetId: 'avatar-uuid-2',
      targetName: 'Bob Resident',
      targetType: 'avatar' as const,
      amount: 100,
      type: 'tip' as const,
      description: 'Old tip',
      timestamp: now - 35 * dayMs,
      status: 'success' as const,
    };

    await economy.recordTransaction(recentTx);
    await economy.recordTransaction(oldTx);

    const history = economy.getTransactions();
    expect(history.length).toBe(1);
    expect(history[0].id).toBe('tx-recent-1');
  });

  it('filters transactions by search query', async () => {
    const now = Date.now();

    await economy.recordTransaction({
      id: 'tx-1',
      description: 'Club Tip Jar',
      targetName: 'Tipping Object',
      targetId: 'obj-555',
      amount: 25,
      type: 'payment',
      timestamp: now - 1000,
      status: 'success',
    });

    await economy.recordTransaction({
      id: 'tx-2',
      description: 'Gift for friend',
      targetName: 'Samantha',
      targetId: 'avatar-200',
      amount: 100,
      type: 'tip',
      timestamp: now - 500,
      status: 'success',
    });

    const matchDescription = economy.getTransactions('Club');
    expect(matchDescription.length).toBe(1);
    expect(matchDescription[0].id).toBe('tx-1');

    const matchName = economy.getTransactions('Samantha');
    expect(matchName.length).toBe(1);
    expect(matchName[0].id).toBe('tx-2');

    const matchAmount = economy.getTransactions('100');
    expect(matchAmount.length).toBe(1);
    expect(matchAmount[0].id).toBe('tx-2');

    const noMatch = economy.getTransactions('NonExistentKeyword');
    expect(noMatch.length).toBe(0);
  });

  it('calculates economy statistics accurately', async () => {
    const now = Date.now();

    await economy.recordTransaction({
      id: 'tx-spend-1',
      amount: -50,
      type: 'payment',
      description: 'Object purchase',
      timestamp: now - 2000,
      status: 'success',
    });

    await economy.recordTransaction({
      id: 'tx-receive-1',
      amount: 200,
      type: 'transfer',
      description: 'Payment received',
      timestamp: now - 1000,
      status: 'success',
    });

    const stats = economy.getStats();
    expect(stats.balance).toBe(500);
    expect(stats.totalTransactions).toBe(2);
    expect(stats.totalSpent30Days).toBe(50);
    expect(stats.totalReceived30Days).toBe(200);
  });

  it('handles payObject RPC execution and errors', async () => {
    vi.spyOn(slBridge, 'payObject').mockResolvedValueOnce({
      paid: true,
      targetId: 'obj-uuid-999',
      amount: 50,
      description: 'Test Object Payment',
    });

    const tx = await economy.payObject({
      targetId: 'obj-uuid-999',
      targetName: 'Tip Vendor',
      amount: 50,
      description: 'Test Object Payment',
    });

    expect(tx.targetId).toBe('obj-uuid-999');
    expect(tx.amount).toBe(50);
    expect(tx.status).toBe('success');
  });

  it('rejects invalid payment requests with zero or negative amounts', async () => {
    await expect(
      economy.payObject({
        targetId: 'obj-uuid-1',
        amount: 0,
      }),
    ).rejects.toThrow('Payment amount must be a positive integer');

    await expect(
      economy.payAvatar({
        targetId: 'avatar-uuid-1',
        amount: -10,
      }),
    ).rejects.toThrow('Payment amount must be a positive integer');
  });

  it('handles RPC errors for declined payments', async () => {
    economy.balance = 5000;
    vi.spyOn(slBridge, 'payAvatar').mockRejectedValueOnce(
      new Error('Insufficient funds to complete payment'),
    );

    await expect(
      economy.payAvatar({
        targetId: 'avatar-uuid-fail',
        targetName: 'Declined Resident',
        amount: 1000,
      }),
    ).rejects.toThrow('Insufficient funds to complete payment');

    // Verify failed transaction was logged in history
    const failedTx = economy.transactions.find((t) => t.targetId === 'avatar-uuid-fail');
    expect(failedTx).toBeDefined();
    expect(failedTx?.status).toBe('failed');
  });

  it('serializes MoneyTransferRequest UDP packets accurately', () => {
    const packet = economy.serializeMoneyTransferRequest({
      agentId: '84411fb2-a581-4202-990a-5c2105e1975e',
      sessionId: '11111111-2222-3333-4444-555555555555',
      destinationId: '99999999-8888-7777-6666-555555555555',
      amount: 250,
      transactionType: 5001,
      transactionFlags: 1,
      description: 'Vendor Purchase',
    });

    expect(packet).toBeInstanceOf(Uint8Array);
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    // 6-byte UDP header: Reliable (0x40), sequence BE, extraHeaderLen (0)
    expect(packet[0]).toBe(0x40);
    expect(packet[5]).toBe(0);
    // Canonical Message ID 0xFFFF0137 (Low 311) at offset 6
    expect(view.getUint32(6, false)).toBe(0xffff0137);
    // Canonical MoneyData: SourceID(42..58), DestID(58..74), Flags(74), Amount(75..79), AggregatePermNextOwner(79), AggregatePermInventory(80), TransactionType(81..85), Description Var1(85..)
    expect(view.getInt32(75, true)).toBe(250);
    expect(view.getInt32(81, true)).toBe(5001);
    const descLen = packet[85];
    expect(descLen).toBe('Vendor Purchase'.length + 1);
    expect(packet[86 + descLen - 1]).toBe(0); // NUL-terminated
  });

  it('automatically deducts balance and emits balance_updated event on successful payment', async () => {
    economy.balance = 500;
    const balanceListener = vi.fn();
    economy.on('balance_updated', balanceListener);

    vi.spyOn(slBridge, 'payObject').mockResolvedValueOnce({
      paid: true,
      targetId: 'vendor-123',
      amount: 150,
      description: 'Buying shirt',
    });

    const tx = await economy.payObject({
      targetId: 'vendor-123',
      targetName: 'Clothing Vendor',
      amount: 150,
      description: 'Buying shirt',
    });

    expect(tx.status).toBe('success');
    expect(economy.balance).toBe(350);
    expect(balanceListener).toHaveBeenCalledWith({
      balance: 350,
      currencySymbol: 'L$',
      isZeroCurrency: false,
    });
  });

  it('blocks payments exceeding available L$ balance', async () => {
    economy.balance = 100;

    await expect(
      economy.payObject({
        targetId: 'vendor-expensive',
        amount: 250,
      }),
    ).rejects.toThrow('Insufficient L$ balance');

    await expect(
      economy.payAvatar({
        targetId: 'avatar-rich',
        amount: 500,
      }),
    ).rejects.toThrow('Insufficient L$ balance');
  });

  it('invokes PayObject capability RPC when capability URL is available', async () => {
    economy.balance = 1000;
    vi.spyOn(economy.syncEngine.capabilitiesManager, 'getPayObjectUrl').mockReturnValue(
      'https://sim.secondlife.com/cap/pay_object_test',
    );
    const capSpy = vi
      .spyOn(economy.syncEngine.capabilitiesManager, 'executePayObjectCapability')
      .mockResolvedValueOnce({ success: true, transaction: { id: 'cap_tx_777' } });

    const tx = await economy.payObject({
      targetId: 'scripted-vendor-99',
      targetName: 'Scripted Vendor',
      amount: 250,
      description: 'PayObject RPC Test',
    });

    expect(capSpy).toHaveBeenCalledWith('scripted-vendor-99', 250, 'PayObject RPC Test');
    expect(tx.id).toBe('cap_tx_777');
    expect(economy.balance).toBe(750);
  });

  it('CapabilitiesManager.executePayObjectCapability sends POST request with JSON payload', async () => {
    const caps = economy.syncEngine.capabilitiesManager;
    caps.setCapability('PayObject', 'https://sim.secondlife.com/cap/pay_object_endpoint');

    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, transaction: { id: 'cap-999' } }),
    });
    vi.stubGlobal('fetch', fetchSpy);

    const result = await caps.executePayObjectCapability('obj-123', 50, 'Tip for item');

    expect(fetchSpy).toHaveBeenCalledWith('https://sim.secondlife.com/cap/pay_object_endpoint', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        object_id: 'obj-123',
        amount: 50,
        description: 'Tip for item',
      }),
    });
    expect(result).toEqual({ success: true, transaction: { id: 'cap-999' } });
    vi.unstubAllGlobals();
  });

  it('filters transactions by date range, transaction type, and avatar filter options', async () => {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    await economy.recordTransaction({
      id: 'tx-opt-1',
      description: 'Vendor Item Purchase',
      targetName: 'Merchant Avatar',
      targetId: 'avatar-merchant-1',
      amount: -150,
      type: 'purchase',
      timestamp: now - 1 * dayMs,
      status: 'success',
    });

    await economy.recordTransaction({
      id: 'tx-opt-2',
      description: 'DJ Tip',
      targetName: 'Musician Resident',
      targetId: 'avatar-dj-2',
      amount: 50,
      type: 'tip',
      timestamp: now - 10 * dayMs,
      status: 'success',
    });

    await economy.recordTransaction({
      id: 'tx-opt-3',
      description: 'Land Refund',
      targetName: 'System Governor',
      targetId: 'sys-gov-3',
      amount: 500,
      type: 'refund',
      timestamp: now - 20 * dayMs,
      status: 'success',
    });

    // Filter by type
    const purchases = economy.getTransactions({ type: 'purchase' });
    expect(purchases.length).toBe(1);
    expect(purchases[0].id).toBe('tx-opt-1');

    const debits = economy.getTransactions({ type: 'debit' });
    expect(debits.map((t) => t.id)).toContain('tx-opt-1');

    const credits = economy.getTransactions({ type: 'credit' });
    expect(credits.map((t) => t.id)).toContain('tx-opt-2');
    expect(credits.map((t) => t.id)).toContain('tx-opt-3');

    // Filter by avatar
    const merchantTxs = economy.getTransactions({ avatar: 'Merchant Avatar' });
    expect(merchantTxs.length).toBe(1);
    expect(merchantTxs[0].id).toBe('tx-opt-1');

    // Filter by date range
    const recent7Days = economy.getTransactions({ dateRange: '7days' });
    expect(recent7Days.length).toBe(1);
    expect(recent7Days[0].id).toBe('tx-opt-1');

    const recent14Days = economy.getTransactions({ dateRange: '14days' });
    expect(recent14Days.length).toBe(2);

    // Filter by custom date boundaries
    const customRange = economy.getTransactions({
      startDate: now - 15 * dayMs,
      endDate: now - 5 * dayMs,
    });
    expect(customRange.length).toBe(1);
    expect(customRange[0].id).toBe('tx-opt-2');

    // Filter by free-text search query
    const searchResults = economy.getTransactions({ searchQuery: 'Governor' });
    expect(searchResults.length).toBe(1);
    expect(searchResults[0].id).toBe('tx-opt-3');
  });
});
