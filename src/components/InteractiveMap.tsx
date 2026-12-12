import React, { useEffect, useRef } from 'react';
import * as L from 'leaflet';
import { BarangayName, EvacuationCenter, Household } from '../types';
import { BARANGAY_CONFIG } from '../data/initialData';

interface InteractiveMapProps {
  barangay: BarangayName;
  households?: Household[];
  centers?: EvacuationCenter[];
  mode?: 'dashboard' | 'pin-picker';
  selectedLocation?: { lat: number; lng: number };
  onSelectLocation?: (location: { lat: number; lng: number }) => void;
  onSelectHousehold?: (household: Household) => void;
  onAssignCenter?: (household: Household) => void;
  highlightHouseholdId?: string;
  className?: string;
}

const createTextElement = <K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
  text: string
): HTMLElementTagNameMap[K] => {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
};

const createDetailRow = (label: string, value: string, valueClassName = ''): HTMLDivElement => {
  const row = document.createElement('div');
  row.className = 'text-slate-600 mb-1';

  const labelElement = createTextElement('strong', '', `${label}:`);
  const valueElement = createTextElement('span', valueClassName, value);
  row.append(labelElement, document.createTextNode(' '), valueElement);

  return row;
};

export const InteractiveMap: React.FC<InteractiveMapProps> = ({
  barangay,
  households = [],
  centers = [],
  mode = 'dashboard',
  selectedLocation,
  onSelectLocation,
  onSelectHousehold,
  highlightHouseholdId,
  className = 'h-[360px] w-full',
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const pickerMarkerRef = useRef<L.Marker | null>(null);

  // Initialize Map
  useEffect(() => {
    if (!mapContainerRef.current) return;

    // Clean up if map already attached
    if (mapInstanceRef.current) {
      mapInstanceRef.current.remove();
      mapInstanceRef.current = null;
    }

    const config = BARANGAY_CONFIG[barangay] || BARANGAY_CONFIG.Buang;
    const initialCenter = selectedLocation || config.center;

    const map = L.map(mapContainerRef.current, {
      center: [initialCenter.lat, initialCenter.lng],
      zoom: 15,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    const markersGroup = L.layerGroup().addTo(map);
    markersLayerRef.current = markersGroup;
    mapInstanceRef.current = map;

    // In pin-picker mode, handle map clicks
    if (mode === 'pin-picker') {
      map.on('click', (e: L.LeafletMouseEvent) => {
        const { lat, lng } = e.latlng;
        if (onSelectLocation) {
          onSelectLocation({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
        }
      });
    }

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, [barangay, mode]);

  // Update center when barangay changes
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    const config = BARANGAY_CONFIG[barangay] || BARANGAY_CONFIG.Buang;
    mapInstanceRef.current.panTo([config.center.lat, config.center.lng]);
  }, [barangay]);

  // Render Markers
  useEffect(() => {
    if (!mapInstanceRef.current || !markersLayerRef.current) return;
    const map = mapInstanceRef.current;
    const markersGroup = markersLayerRef.current;
    markersGroup.clearLayers();

    // Custom Icon Creators
    const createHouseholdIcon = (status: 'EMERGENCY' | 'MODERATE' | 'SAFE', isHighlighted: boolean) => {
      let bg = '#16a34a'; // Green
      let text = 'SAFE';
      let hasRingAnimation = false;

      if (status === 'EMERGENCY') {
        bg = '#dc2626'; // Red
        text = 'EVAC';
        hasRingAnimation = true;
      } else if (status === 'MODERATE') {
        bg = '#d97706'; // Amber/Yellow
        text = 'EVACUATED';
        hasRingAnimation = true;
      }

      const highlightRing = isHighlighted ? 'ring-4 ring-blue-500 scale-110' : 'ring-2 ring-white';
      const iconWidth = status === 'MODERATE' ? 88 : 32;
      const iconShape = status === 'MODERATE' ? 'rounded-xl' : 'rounded-full';
      const fontSize = status === 'MODERATE' ? '8px' : '9px';

      const root = document.createElement('div');
      root.className = 'relative flex items-center justify-center transition-transform hover:scale-125 cursor-pointer';

      if (hasRingAnimation) {
        const ring = document.createElement('div');
        ring.className = status === 'EMERGENCY'
          ? 'absolute -inset-2 rounded-full border-2 border-red-500 animate-ping opacity-75'
          : 'absolute -inset-1 rounded-full border border-amber-400 animate-pulse';
        root.append(ring);
      }

      const body = document.createElement('div');
      body.className = `${iconShape} flex items-center justify-center shadow-lg text-white font-bold leading-none ${highlightRing}`;
      body.style.backgroundColor = bg;
      body.style.width = `${iconWidth}px`;
      body.style.height = '32px';
      body.style.fontSize = fontSize;
      body.append(createTextElement('span', '', text));

      const pointer = document.createElement('div');
      pointer.className = 'w-2 h-2 absolute -bottom-1 rotate-45';
      pointer.style.backgroundColor = bg;
      body.append(pointer);
      root.append(body);

      return L.divIcon({
        className: 'custom-map-pin',
        html: root,
        iconSize: [iconWidth, 32],
        iconAnchor: [iconWidth / 2, 32],
        popupAnchor: [0, -32],
      });
    };

    const createCenterIcon = (name: string, assigned: number, capacity: number) => {
      const isFull = assigned >= capacity;
      const bg = isFull ? '#7f1d1d' : '#2563eb';

      const root = document.createElement('div');
      root.className = 'relative flex items-center justify-center transition-transform hover:scale-110 cursor-pointer';
      const body = document.createElement('div');
      body.className = 'px-2 py-1 rounded-lg flex items-center gap-1.5 shadow-xl text-white font-semibold text-[10px] ring-2 ring-white border border-blue-200';
      body.style.backgroundColor = bg;
      body.append(createTextElement('span', 'text-xs', '🏢'));

      const details = document.createElement('div');
      details.className = 'flex flex-col text-left leading-tight';
      details.append(
        createTextElement('span', 'font-bold truncate max-w-[90px]', name),
        createTextElement('span', 'text-[9px] text-blue-100', `${assigned}/${capacity} Families`)
      );
      body.append(details);
      root.append(body);

      return L.divIcon({
        className: 'custom-center-pin',
        html: root,
        iconSize: [110, 36],
        iconAnchor: [55, 36],
        popupAnchor: [0, -36],
      });
    };

    if (mode === 'dashboard') {
      // Add Evacuation Centers
      centers.forEach((center) => {
        const liveAssigned = households.filter(
          (household) =>
            household.evacuationCenterId === center.id &&
            household.status === 'MODERATE' &&
            household.evacuationVerificationStatus === 'Verified'
        ).length;
        const assigned = households.length > 0 ? liveAssigned : (center.assignedCount ?? 0);
        const marker = L.marker([center.location.lat, center.location.lng], {
          icon: createCenterIcon(center.name, assigned, center.capacityFamilies),
        });

        const popupContent = document.createElement('div');
        popupContent.className = 'p-2 text-slate-800 text-xs font-sans min-w-[200px]';
        const heading = document.createElement('div');
        heading.className = 'font-bold text-sm text-blue-700 mb-1 flex items-center gap-1';
        heading.append(createTextElement('span', '', '🏢'), document.createTextNode(` ${center.name}`));

        const statusRow = document.createElement('div');
        statusRow.className = 'text-slate-600 mb-1';
        statusRow.append(
          createTextElement('strong', '', 'Status:'),
          document.createTextNode(' '),
          createTextElement(
            'span',
            `font-semibold ${center.status === 'Open' ? 'text-green-600' : 'text-red-600'}`,
            center.status
          )
        );

        const facilities = document.createElement('div');
        facilities.className = 'text-[10px] text-slate-500 bg-slate-100 p-1.5 rounded';
        facilities.append(
          createTextElement('strong', '', 'Facilities:'),
          document.createTextNode(` ${(center.facilities ?? []).join(', ')}`)
        );

        popupContent.append(
          heading,
          createDetailRow('Barangay', `${center.barangay} (${center.purok})`),
          statusRow,
          createDetailRow('Capacity', `${assigned} / ${center.capacityFamilies} Families`),
          createDetailRow('Contact', `${center.managerName} (${center.managerContact})`),
          facilities
        );

        marker.bindPopup(popupContent);
        marker.addTo(markersGroup);
      });

      // Add Households
      households.forEach((hh) => {
        const isHighlighted = hh.id === highlightHouseholdId;
        const effectiveStatus: 'EMERGENCY' | 'MODERATE' | 'SAFE' =
          hh.status === 'EMERGENCY'
            ? 'EMERGENCY'
            : hh.status === 'MODERATE' || Boolean(hh.evacuationCenterId)
            ? 'MODERATE'
            : 'SAFE';
        const marker = L.marker([hh.location.lat, hh.location.lng], {
          icon: createHouseholdIcon(effectiveStatus, isHighlighted),
          zIndexOffset: effectiveStatus === 'EMERGENCY' ? 1000 : 100,
        });

        // Direct click on marker opens details modal
        marker.on('click', () => {
          if (onSelectHousehold) {
            onSelectHousehold(hh);
          }
        });

        marker.addTo(markersGroup);
      });
    }

    // Pin Picker Mode
    if (mode === 'pin-picker' && selectedLocation) {
      if (pickerMarkerRef.current) {
        pickerMarkerRef.current.remove();
      }

      const pickerIcon = L.divIcon({
        className: 'custom-picker-pin',
        html: `
          <div class="relative flex items-center justify-center">
            <div class="w-10 h-10 bg-indigo-600 rounded-full flex items-center justify-center text-white shadow-2xl ring-4 ring-white border-2 border-indigo-700 animate-bounce">
              <svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>
            </div>
            <div class="w-2.5 h-2.5 bg-indigo-900 rounded-full absolute -bottom-1"></div>
          </div>
        `,
        iconSize: [40, 40],
        iconAnchor: [20, 40],
      });

      const pickerMarker = L.marker([selectedLocation.lat, selectedLocation.lng], {
        icon: pickerIcon,
        draggable: true,
      }).addTo(markersGroup);

      pickerMarker.on('dragend', (e: L.DragEndEvent) => {
        const marker = e.target;
        const position = marker.getLatLng();
        if (onSelectLocation) {
          onSelectLocation({
            lat: Number(position.lat.toFixed(6)),
            lng: Number(position.lng.toFixed(6)),
          });
        }
      });

      const pickerPopup = document.createElement('div');
      pickerPopup.className = 'text-xs p-1 text-slate-800';
      pickerPopup.append(
        createTextElement('strong', 'text-indigo-600', 'Selected Household Pin'),
        document.createElement('br'),
        document.createTextNode(`Lat: ${selectedLocation.lat}`),
        document.createElement('br'),
        document.createTextNode(`Lng: ${selectedLocation.lng}`),
        document.createElement('br'),
        createTextElement('span', 'text-[10px] text-slate-500', 'Drag pin or click map to reposition.')
      );
      pickerMarker.bindPopup(pickerPopup).openPopup();

      pickerMarkerRef.current = pickerMarker;
    }
  }, [households, centers, mode, selectedLocation, highlightHouseholdId, onSelectHousehold, onSelectLocation]);

  return (
    <div className="relative w-full rounded-xl overflow-hidden border border-slate-200 shadow-sm bg-slate-50 isolate z-0">
      <div ref={mapContainerRef} className={className} />
      
      {/* Map Control Legend Overlay */}
      {mode === 'dashboard' && (
        <div className="absolute bottom-2 left-2 z-10 bg-white/95 backdrop-blur-sm px-3 py-2 rounded-lg shadow-md border border-slate-200 text-[11px] flex flex-wrap items-center gap-3 pointer-events-auto">
          <div className="flex items-center gap-1">
            <span className="w-3 h-3 rounded-full bg-red-600 animate-ping inline-block" style={{ animationDuration: '2s' }}></span>
            <span className="font-semibold text-red-700">Must Evacuate (Emergency)</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-3 h-3 rounded-full bg-amber-500 inline-block"></span>
            <span className="font-semibold text-amber-700">Evacuated</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="w-3 h-3 rounded-full bg-emerald-600 inline-block"></span>
            <span className="font-semibold text-emerald-700">Safe at Home</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-xs">🏢</span>
            <span className="font-semibold text-blue-700">Evac Center</span>
          </div>
        </div>
      )}

      {mode === 'pin-picker' && (
        <div className="absolute top-2 right-2 z-10 bg-white/95 backdrop-blur-sm px-3 py-1.5 rounded-lg shadow border border-slate-200 text-xs text-slate-700 pointer-events-auto">
          💡 Click on map or drag purple marker to pin home location
        </div>
      )}
    </div>
  );
};
