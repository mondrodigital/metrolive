"use client";

import React, { useState } from "react";
import AddressPicker, { type SelectedAddress } from "./AddressPicker";
import {
  PLACE_ICON_OPTIONS,
  type PlaceIcon,
  type SavedPlace,
  type SavedPlacesStore,
} from "@/lib/saved-places";

export interface TripPoint {
  label: string;
  lat?: number;
  lon?: number;
}

/** Which form is open: Home, a new place, or an existing place by id. */
export type PlaceForm = "home" | "new" | { editId: string };

interface TripViewProps {
  from: TripPoint;
  to: TripPoint;
  savedPlaces: SavedPlacesStore;
  initialForm: PlaceForm | null;
  onSubmitTrip: (from: TripPoint, to: TripPoint) => void;
  onSavePlaces: (next: SavedPlacesStore) => void;
  /** Copies a link that carries the saved places to another browser. */
  onCopyPlaces: () => void;
  /** A place to prefill when saving the current destination. */
  prefill?: TripPoint;
  /** Saved a new Home or place: show its route. */
  onSavedPlace: (next: SavedPlacesStore) => void;
}

async function geocode(label: string): Promise<SelectedAddress | null> {
  try {
    const r = await fetch(`/api/geocode?q=${encodeURIComponent(label)}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { results?: SelectedAddress[] };
    const hit = j.results?.[0];
    return hit ? { label: hit.label, lat: hit.lat, lon: hit.lon } : null;
  } catch {
    return null;
  }
}

export default function TripView({
  from,
  to,
  savedPlaces,
  initialForm,
  prefill,
  onSubmitTrip,
  onSavePlaces,
  onCopyPlaces,
  onSavedPlace,
}: TripViewProps) {
  const [draftFrom, setDraftFrom] = useState<TripPoint>(from);
  const [draftTo, setDraftTo] = useState<TripPoint>(to);
  const [form, setForm] = useState<PlaceForm | null>(initialForm);

  return (
    <div className="bl-trip">
      {!form && (
        <form
          className="bl-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (draftFrom.label.trim() && draftTo.label.trim()) onSubmitTrip(draftFrom, draftTo);
          }}
        >
          <AddressPicker
            dotClass="from"
            value={draftFrom.label}
            placeholder="Starting address or place"
            ariaLabel="From"
            allowGps
            onChange={(label) => setDraftFrom({ label })}
            autoFocus={!from.label}
            onSelect={(from) => {
              setDraftFrom(from);
              if (draftTo.label.trim()) onSubmitTrip(from, draftTo);
            }}
          />
          <AddressPicker
            dotClass="to"
            value={draftTo.label}
            placeholder="Destination address or place"
            ariaLabel="To"
            onChange={(label) => setDraftTo({ label })}
            autoFocus={!!from.label && !to.label}
            onSelect={(to) => {
              setDraftTo(to);
              if (draftFrom.label.trim()) onSubmitTrip(draftFrom, to);
            }}
          />
          <button type="submit" className="bl-btn-primary">
            Compare routes
          </button>
        </form>
      )}

      {form ? (
        <PlaceEditor
          key={typeof form === "string" ? form : form.editId}
          form={form}
          savedPlaces={savedPlaces}
          prefill={prefill}
          onCancel={() => setForm(null)}
          onSaved={onSavedPlace}
        />
      ) : (
        <section>
          <h2 className="bl-sub-title">Saved places</h2>
          <div className="bl-list">
            <button type="button" className="bl-list-item" onClick={() => setForm("home")}>
              <span>
                🏠 Home
                <small>{savedPlaces.home?.label ?? "Not set"}</small>
              </span>
              <span className="bl-action">{savedPlaces.home ? "Edit" : "Set"}</span>
            </button>
            {savedPlaces.destinations.map((d) => (
              <div key={d.id} className="bl-list-item">
                <button
                  type="button"
                  className="bl-list-main"
                  onClick={() => {
                    const to = { label: d.label, lat: d.lat, lon: d.lon };
                    setDraftTo(to);
                    if (draftFrom.label.trim()) onSubmitTrip(draftFrom, to);
                  }}
                >
                  {d.icon} {d.name}
                  <small>{d.label}</small>
                </button>
                <span className="bl-actions">
                  <button
                    type="button"
                    className="bl-action"
                    aria-label={`Edit ${d.name}`}
                    onClick={() => setForm({ editId: d.id })}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="bl-action"
                    aria-label={`Remove ${d.name}`}
                    onClick={() => {
                      const destinations = savedPlaces.destinations.filter((x) => x.id !== d.id);
                      onSavePlaces({
                        ...savedPlaces,
                        destinations,
                        activeDestId:
                          savedPlaces.activeDestId === d.id
                            ? destinations[0]?.id ?? null
                            : savedPlaces.activeDestId,
                      });
                    }}
                  >
                    Remove
                  </button>
                </span>
              </div>
            ))}
          </div>
          <button type="button" className="bl-btn" onClick={() => setForm("new")}>
            Add a place
          </button>
          <p className="bl-note">
            Places stay in this browser, even after you refresh or close it.
            {(savedPlaces.home || savedPlaces.destinations.length > 0) &&
              " To use them on another device, copy a link. Anyone with the link can see these addresses."}
          </p>
          {(savedPlaces.home || savedPlaces.destinations.length > 0) && (
            <button type="button" className="bl-action" onClick={onCopyPlaces}>
              Copy link with my places
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function PlaceEditor({
  form,
  savedPlaces,
  prefill,
  onCancel,
  onSaved,
}: {
  form: PlaceForm;
  savedPlaces: SavedPlacesStore;
  prefill?: TripPoint;
  onCancel: () => void;
  onSaved: (next: SavedPlacesStore) => void;
}) {
  const isHome = form === "home";
  const editing =
    typeof form === "object" ? savedPlaces.destinations.find((d) => d.id === form.editId) : undefined;
  const hasWork = savedPlaces.destinations.some((d) => d.name.toLowerCase() === "work");

  const start: TripPoint = isHome
    ? savedPlaces.home ?? { label: "" }
    : editing
    ? { label: editing.label, lat: editing.lat, lon: editing.lon }
    : prefill ?? { label: "" };
  const [name, setName] = useState(
    editing?.name ?? (prefill ? prefill.label.split(",")[0].slice(0, 24) : hasWork ? "" : "Work")
  );
  const [icon, setIcon] = useState<PlaceIcon>(editing?.icon ?? (hasWork || prefill ? "📍" : "💼"));
  const [addr, setAddr] = useState<TripPoint>(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const label = addr.label.trim();
    if (!label) {
      setError("Enter an address first.");
      return;
    }
    setSaving(true);
    const spot =
      addr.lat !== undefined && addr.lon !== undefined
        ? { label, lat: addr.lat, lon: addr.lon }
        : await geocode(label);
    setSaving(false);
    if (!spot) {
      setError("We couldn't find that address. Pick one from the suggestions.");
      return;
    }
    if (isHome) {
      onSaved({ ...savedPlaces, home: spot });
      return;
    }
    const place: SavedPlace = {
      id: editing?.id ?? `place-${Date.now().toString(36)}`,
      name: name.trim() || spot.label.split(",")[0].slice(0, 16),
      icon,
      ...spot,
    };
    onSaved({
      ...savedPlaces,
      destinations: editing
        ? savedPlaces.destinations.map((d) => (d.id === place.id ? place : d))
        : [...savedPlaces.destinations, place],
      activeDestId: place.id,
    });
  }

  return (
    <form className="bl-form" onSubmit={save}>
      <h2 className="bl-sub-title">{isHome ? "Home address" : editing ? `Edit ${editing.name}` : "Add a place"}</h2>
      {!isHome && (
        <>
          <div className="bl-icons" role="group" aria-label="Icon">
            {PLACE_ICON_OPTIONS.map((o) => (
              <button
                key={o.icon}
                type="button"
                aria-pressed={icon === o.icon}
                aria-label={o.label}
                onClick={() => setIcon(o.icon)}
              >
                {o.icon}
              </button>
            ))}
          </div>
          <input
            className="bl-input"
            value={name}
            maxLength={24}
            placeholder="Name, like Work or Gym"
            aria-label="Place name"
            onChange={(e) => setName(e.target.value)}
          />
        </>
      )}
      <AddressPicker
        dotClass={isHome ? "from" : "to"}
        value={addr.label}
        placeholder="Street address or place"
        ariaLabel={isHome ? "Home address" : "Place address"}
        allowGps={isHome}
        onChange={(label) => {
          setAddr({ label });
          setError(null);
        }}
        onSelect={setAddr}
      />
      {error && (
        <p className="bl-error" role="alert">
          {error}
        </p>
      )}
      <div className="bl-form-actions">
        <button type="button" className="bl-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="bl-btn-primary" disabled={saving}>
          {saving ? "Saving…" : "Save place"}
        </button>
      </div>
    </form>
  );
}
