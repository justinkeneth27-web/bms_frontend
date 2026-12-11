import React, { useState } from 'react';
import { BarangayName, EvacuationCenter, Household, ReliefBatch, ReliefDistribution } from '../types';
import { Package, Plus, X, ArrowLeft, Search } from 'lucide-react';

const formatReliefTimestamp = (timestamp: string): string => {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return timestamp;

  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
};

interface ReliefDistributionModalProps {
  barangay: BarangayName;
  households: Household[];
  centers?: EvacuationCenter[];
  reliefRecords: ReliefDistribution[];
  reliefBatches: ReliefBatch[];
  onAddRelief: (relief: ReliefDistribution) => Promise<ReliefDistribution>;
  onCreateBatch: (name: string, barangay: BarangayName) => Promise<ReliefBatch>;
  onClose: () => void;
  preSelectedHousehold?: Household;
}

export const ReliefDistributionModal: React.FC<ReliefDistributionModalProps> = ({
  barangay,
  households,
  centers = [],
  reliefRecords,
  reliefBatches,
  onAddRelief,
  onCreateBatch,
  onClose,
  preSelectedHousehold,
}) => {
  const [screen, setScreen] = useState<'records' | 'batch' | 'form'>(preSelectedHousehold ? 'batch' : 'records');
  const [selectedHouseholdId, setSelectedHouseholdId] = useState<string>(
    preSelectedHousehold?.id || ''
  );
  const [item, setItem] = useState('Family Food Pack (Rice, Canned Goods, Water)');
  const [qty, setQty] = useState('1 Box (10kg Rice + 8 Canned Goods)');
  const [officerName, setOfficerName] = useState(
    barangay === 'Buang' ? 'Hon. Rolando M. Santos' : 'Hon. Cynthia P. Ramos'
  );
  const [notes, setNotes] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [newBatchName, setNewBatchName] = useState('');
  const [isCreatingBatch, setIsCreatingBatch] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedHousehold = households.find((h) => h.id === selectedHouseholdId);
  const selectedBatch = reliefBatches.find((batch) => batch.id === selectedBatchId);
  const claimedHouseholdIds = new Set(
    reliefRecords.filter((record) => record.batchId === selectedBatchId).map((record) => record.householdId)
  );
  const selectedHouseholdAlreadyClaimed = claimedHouseholdIds.has(selectedHouseholdId);
  const assignedCenter = selectedHousehold?.evacuationCenterId
    ? centers.find((c) => c.id === selectedHousehold.evacuationCenterId)
    : undefined;
  const location = selectedHousehold
    ? assignedCenter
      ? `${assignedCenter.name} (${assignedCenter.purok})`
      : selectedHousehold.evacuationCenterId
        ? 'Assigned Evacuation Center'
        : `House / Residence (${selectedHousehold.purok}, Brgy. ${selectedHousehold.barangay})`
    : `Barangay ${barangay} DRRM Desk`;

  const currentRecords = reliefRecords.filter((r) => r.barangay === barangay);
  const filteredRecords = currentRecords.filter((record) =>
    [
      record.recipientName,
      record.purok,
      record.item,
      record.qty,
      record.location,
      record.officerName,
      record.batchName || '',
      record.timestamp,
    ].some((value) => value.toLowerCase().includes(searchQuery.trim().toLowerCase()))
  );
  const filteredHouseholds = households.filter((household) =>
    [household.headOfFamily, household.purok].some((value) =>
      value.toLowerCase().includes(searchQuery.trim().toLowerCase())
    )
  );

  const handleCreateBatch = async () => {
    const name = newBatchName.trim();
    if (!name) {
      setBatchError('Enter a name for this relief batch.');
      return;
    }

    setIsCreatingBatch(true);
    setBatchError(null);
    try {
      const batch = await onCreateBatch(name, barangay);
      setSelectedBatchId(batch.id);
      setNewBatchName('');
      setSubmitError(null);
    } catch (error) {
      setBatchError(error instanceof Error ? error.message : 'Failed to create relief batch.');
    } finally {
      setIsCreatingBatch(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const hh = households.find((h) => h.id === selectedHouseholdId);
    if (!selectedBatch) {
      setSubmitError('Select or create a relief batch before recording a distribution.');
      return;
    }
    if (!hh) {
      setSubmitError('Select a recipient household.');
      return;
    }
    if (selectedHouseholdAlreadyClaimed) {
      setSubmitError('This household has already received relief in this batch.');
      return;
    }

    const newRecord: ReliefDistribution = {
      id: '',
      householdId: hh.id,
      batchId: selectedBatch.id,
      batchName: selectedBatch.name,
      recipientName: hh.headOfFamily,
      barangay,
      purok: hh.purok,
      item,
      qty,
      location,
      timestamp: new Date().toLocaleString(),
      officerName,
      notes: notes.trim() || undefined,
    };

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onAddRelief(newRecord);
      setScreen('batch');
      setNotes('');
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Failed to record relief distribution.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[200] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto select-none privacy-protected-data"
      onCopy={(e) => {
        e.preventDefault();
        if (e.clipboardData) e.clipboardData.clearData();
      }}
      onCut={(e) => {
        e.preventDefault();
        if (e.clipboardData) e.clipboardData.clearData();
      }}
      onPaste={(e) => {
        const target = e.target as HTMLElement;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        e.preventDefault();
      }}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="bg-white w-full max-w-6xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh] select-none privacy-protected-data">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="mr-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-200 hover:text-white rounded-lg transition-all flex items-center gap-1.5 text-xs font-bold border border-slate-700 shadow-xs cursor-pointer group"
              title="Back to Navigation Menu"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-slate-300 group-hover:-translate-x-0.5 transition-transform" />
              <span>Back</span>
            </button>
            <div className="w-8 h-8 rounded-lg bg-emerald-600 flex items-center justify-center shrink-0">
              <Package className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="font-bold text-base">Relief Goods Distribution Log</h2>
              <p className="text-xs text-slate-400">Track and issue relief assistance for Barangay {barangay}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {screen === 'records' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-bold text-slate-800 text-sm">
                  Relief Records ({currentRecords.length} {currentRecords.length === 1 ? 'Distribution' : 'Distributions'})
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setScreen('batch');
                  }}
                  className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition shadow-xs cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Give Relief</span>
                </button>
              </div>

              <div className="relative rounded-xl border border-slate-800 bg-slate-950 p-3">
                <Search className="absolute left-6 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  aria-label="Search relief records"
                  placeholder="Search by recipient name or purok..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2.5 pl-9 pr-3 text-xs font-medium text-slate-100 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>
            </>
          ) : screen === 'batch' ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-bold text-slate-800 text-sm">Select a Batch and Give Relief</h3>
              <button
                type="button"
                onClick={() => setScreen('records')}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Relief Records
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-bold text-slate-800 text-sm">Record Relief for {selectedHousehold?.headOfFamily || 'Household'}</h3>
              <button
                type="button"
                onClick={() => setScreen('batch')}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Households
              </button>
            </div>
          )}

          {screen === 'batch' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Relief Batch *</label>
                  <select
                    value={selectedBatchId}
                    onChange={(e) => {
                      setSelectedBatchId(e.target.value);
                      setBatchError(null);
                    }}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                  >
                    <option value="">Select an existing batch</option>
                    {reliefBatches.map((batch) => (
                      <option key={batch.id} value={batch.id}>{batch.name}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={newBatchName}
                    onChange={(e) => setNewBatchName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleCreateBatch();
                      }
                    }}
                    maxLength={120}
                    placeholder="New batch name (e.g. December 2026 Food Packs)"
                    className="min-w-0 flex-1 px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreateBatch()}
                    disabled={isCreatingBatch || !newBatchName.trim()}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold"
                  >
                    {isCreatingBatch ? 'Creating...' : 'Create Batch'}
                  </button>
                </div>
                <p className="text-[10px] text-slate-600">
                  Each household can receive one distribution per batch. Older records remain unassigned.
                </p>
                {batchError && <p role="alert" className="text-xs font-semibold text-red-700">{batchError}</p>}
              </div>

              {selectedBatch ? (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <h4 className="font-bold text-slate-800 text-sm">
                      Households in {selectedBatch.name}
                    </h4>
                    <div className="relative w-full max-w-sm">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        aria-label="Search households"
                        placeholder="Search household or purok..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs font-medium text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                      />
                    </div>
                  </div>
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] text-left text-xs border-collapse">
                        <thead className="bg-slate-50 border-b border-slate-200 font-bold text-slate-700">
                          <tr>
                            <th className="p-3">Household</th>
                            <th className="p-3">Purok</th>
                            <th className="p-3">Members</th>
                            <th className="p-3">Claim Status</th>
                            <th className="p-3">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredHouseholds.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="p-6 text-center text-slate-400">
                                No households match your search.
                              </td>
                            </tr>
                          ) : (
                            filteredHouseholds.map((household) => {
                              const alreadyClaimed = claimedHouseholdIds.has(household.id);
                              return (
                                <tr key={household.id} className="hover:bg-slate-50">
                                  <td className="p-3 font-bold text-slate-900">{household.headOfFamily}</td>
                                  <td className="p-3 text-slate-600">{household.purok}</td>
                                  <td className="p-3 text-slate-600">{household.numberOfMembers}</td>
                                  <td className="p-3">
                                    <span className={`font-bold ${alreadyClaimed ? 'text-slate-500' : 'text-emerald-700'}`}>
                                      {alreadyClaimed ? 'Already Claimed' : 'Not Yet Claimed'}
                                    </span>
                                  </td>
                                  <td className="p-3">
                                    <button
                                      type="button"
                                      disabled={alreadyClaimed}
                                      onClick={() => {
                                        setSelectedHouseholdId(household.id);
                                        setSubmitError(null);
                                        setScreen('form');
                                      }}
                                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 text-white rounded-lg text-[11px] font-bold disabled:cursor-not-allowed"
                                    >
                                      {alreadyClaimed ? 'Already Claimed' : 'Give Relief'}
                                    </button>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : (
                <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
                  Select or create a batch to see household claim status.
                </p>
              )}
            </div>
          )}

          {/* New Relief Form */}
          {screen === 'form' && (
            <form onSubmit={handleSubmit} className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-2xl space-y-4">
              <div className="font-bold text-sm text-emerald-900 flex items-center gap-2">
                <Package className="w-4 h-4 text-emerald-700" />
                <span>Log Relief Distribution Entry</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                <div className="sm:col-span-2 md:col-span-3 rounded-xl border border-emerald-200 bg-white p-3">
                  <p className="text-[11px] text-slate-600">Relief Batch</p>
                  <p className="text-sm font-bold text-slate-900">{selectedBatch?.name || 'No batch selected'}</p>
                  <p className="mt-2 text-[11px] text-slate-600">Recipient Household</p>
                  <p className="text-sm font-bold text-slate-900">
                    {selectedHousehold?.headOfFamily || 'Household not found'}
                    {selectedHousehold ? ` - ${selectedHousehold.purok}` : ''}
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Relief Item / Pack Type *
                  </label>
                  <input
                    type="text"
                    required
                    value={item}
                    onChange={(e) => setItem(e.target.value)}
                    placeholder="e.g. Food Pack, Hygiene Kit, Sleeping Mat"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Quantity & Contents
                  </label>
                  <input
                    type="text"
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    placeholder="e.g. 2 Packs + 10L Water"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Distribution Venue / Location
                  </label>
                  <input
                    type="text"
                    readOnly
                    disabled
                    value={location}
                    title="Automatically set from the recipient household's assigned evacuation center"
                    className="w-full px-3 py-2 bg-slate-100 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 cursor-not-allowed opacity-90"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Distributing Official
                  </label>
                  <input
                    type="text"
                    value={officerName}
                    onChange={(e) => setOfficerName(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Notes / Remarks
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. Recipient has infant requiring additional milk formula."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium"
                  />
                </div>
              </div>

              {submitError && <p role="alert" className="text-xs font-semibold text-red-700">{submitError}</p>}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setScreen('batch')}
                  className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 rounded-lg text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSubmitting ||
                    !selectedBatchId ||
                    !selectedHouseholdId ||
                    selectedHouseholdAlreadyClaimed
                  }
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-xs cursor-pointer"
                >
                  {isSubmitting ? 'Recording...' : 'Record Distribution'}
                </button>
              </div>
            </form>
          )}

          {/* History Table */}
          {screen === 'records' && (
            <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 font-bold text-slate-700">
                    <tr>
                      <th className="p-3">Recipient</th>
                      <th className="p-3">Relief Batch</th>
                      <th className="p-3">Item Provided</th>
                      <th className="p-3">Quantity</th>
                      <th className="p-3">Location</th>
                      <th className="p-3">Officer</th>
                      <th className="p-3" title="Automatically set when the official records the distribution.">
                        Date / Time Given
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecords.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-6 text-center text-slate-400">
                          {searchQuery.trim()
                            ? 'No relief distributions match your search.'
                            : 'No relief distributions recorded today.'}
                        </td>
                      </tr>
                    ) : (
                      filteredRecords.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="p-3 font-bold text-slate-900">
                            {r.recipientName}
                            <span className="block text-[10px] text-slate-500 font-normal">{r.purok}</span>
                          </td>
                          <td className="p-3 text-slate-700">{r.batchName || 'Unassigned'}</td>
                          <td className="p-3 font-medium text-slate-800">{r.item}</td>
                          <td className="p-3 font-mono text-emerald-700 font-bold">{r.qty}</td>
                          <td className="p-3 text-slate-600">{r.location}</td>
                          <td className="p-3 text-slate-700">{r.officerName}</td>
                          <td className="p-3 text-slate-500 font-mono text-[11px]">
                            {formatReliefTimestamp(r.timestamp)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
