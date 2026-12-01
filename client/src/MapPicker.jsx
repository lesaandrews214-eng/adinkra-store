import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export default function MapPicker({ location, onChange, readOnly = false, label, t, mapConfig }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');

  onChangeRef.current = onChange;

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const initialPoint = location
      ? [Number(location.lat), Number(location.lon)]
      : [mapConfig.defaultCenter.latitude, mapConfig.defaultCenter.longitude];
    const map = L.map(containerRef.current, { scrollWheelZoom: false })
      .setView(initialPoint, location ? mapConfig.detailZoom : mapConfig.defaultZoom);

    L.tileLayer(mapConfig.tileUrl, {
      maxZoom: mapConfig.maxZoom,
      attribution: mapConfig.tileAttribution
    }).addTo(map);
    mapRef.current = map;

    const updatePin = point => {
      const nextLocation = { lat: Number(point.lat), lon: Number(point.lng) };
      if (markerRef.current) markerRef.current.setLatLng(point);
      else {
        markerRef.current = L.marker(point, { draggable: !readOnly }).addTo(map);
        markerRef.current.on('dragend', event => {
          const moved = event.target.getLatLng();
          onChangeRef.current?.({ lat: moved.lat, lon: moved.lng });
        });
      }
      onChangeRef.current?.(nextLocation);
    };

    if (!readOnly) map.on('click', event => updatePin(event.latlng));
    if (location) {
      markerRef.current = L.marker(initialPoint, { draggable: !readOnly }).addTo(map);
      if (!readOnly) {
        markerRef.current.on('dragend', event => {
          const moved = event.target.getLatLng();
          onChangeRef.current?.({ lat: moved.lat, lon: moved.lng });
        });
      }
    }

    const frame = requestAnimationFrame(() => map.invalidateSize());
    return () => {
      cancelAnimationFrame(frame);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, [readOnly, mapConfig]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || readOnly) return;
    if (!location) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    const point = [Number(location.lat), Number(location.lon)];
    if (markerRef.current) markerRef.current.setLatLng(point);
    else {
      markerRef.current = L.marker(point, { draggable: true }).addTo(map);
      markerRef.current.on('dragend', event => {
        const moved = event.target.getLatLng();
        onChangeRef.current?.({ lat: moved.lat, lon: moved.lng });
      });
    }
  }, [location, readOnly]);

  async function searchPlace(event) {
    event.preventDefault();
    const searchTerm = query.trim();
    if (searchTerm.length < mapConfig.searchMinLength) {
      setSearchError(t('mapSearchNoPlace'));
      return;
    }

    setSearching(true);
    setSearchError('');
    try {
      const response = await fetch(`/api/maps/search?q=${encodeURIComponent(searchTerm)}`);
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error || t('mapSearchUnavailable'));
      if (!Number.isFinite(Number(result?.lat)) || !Number.isFinite(Number(result?.lon))) {
        throw new Error(t('mapSearchUnavailable'));
      }
      const point = L.latLng(Number(result.lat), Number(result.lon));
      mapRef.current?.setView(point, mapConfig.detailZoom);
      if (mapRef.current) {
        if (markerRef.current) markerRef.current.setLatLng(point);
        else {
          markerRef.current = L.marker(point, { draggable: true }).addTo(mapRef.current);
          markerRef.current.on('dragend', markerEvent => {
            const moved = markerEvent.target.getLatLng();
            onChangeRef.current?.({ lat: moved.lat, lon: moved.lng });
          });
        }
      }
      onChangeRef.current?.({ lat: point.lat, lon: point.lng });
    } catch (cause) {
      setSearchError(cause instanceof Error ? cause.message : t('mapSearchUnavailable'));
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="map-picker">
      {!readOnly && (
        <>
          <label htmlFor="map-search-input">{t('findPlace')}</label>
          <div className="map-search" role="search">
            <input
              id="map-search-input"
              type="search"
              maxLength={mapConfig.searchMaxLength}
              placeholder={t('mapSearchPlaceholder')}
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') searchPlace(event);
              }}
              disabled={searching}
            />
            <button type="button" className="button-dark" disabled={searching} onClick={searchPlace}>
              {searching ? t('processing') : t('search')}
            </button>
          </div>
          <small className="map-note">{t('mapPrivacy')}</small>
          {searchError && <p className="map-error" role="status">{searchError}</p>}
        </>
      )}
      <div
        ref={containerRef}
        className="map-frame"
        role={readOnly ? 'img' : 'application'}
        aria-label={label}
      />
      {!readOnly && (
        <p className="map-status" role="status" aria-live="polite">
          {location ? t('pinSelected') : t('pinPrompt')}
        </p>
      )}
    </div>
  );
}
