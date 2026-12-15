'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { useToast } from './ToastContext';
import { useAuth } from './AuthContext';

export interface SavedListingItem {
  id: string;
  title: string;
  price: number;
  priceType?: string;
  images?: string[];
  categoryNameDe?: string;
  locationCity?: string;
  locationPlz?: string;
  postedDate?: string;
}

interface FavoritesContextType {
  favorites: string[];
  savedListings: SavedListingItem[];
  isFavorited: (id: string) => boolean;
  toggleFavorite: (listing: SavedListingItem) => Promise<boolean>;
  removeFavorite: (id: string) => Promise<void>;
  favoritesCount: number;
}

const FavoritesContext = createContext<FavoritesContextType | undefined>(undefined);

export function FavoritesProvider({ children }: { children: ReactNode }) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const [favorites, setFavorites] = useState<string[]>([]);
  const [savedListings, setSavedListings] = useState<SavedListingItem[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  // Load favorites from DB when logged in, or localStorage for guests
  useEffect(() => {
    let cancelled = false;

    const loadFavorites = async () => {
      if (user) {
        try {
          const res = await fetch('/api/favorites');
          if (res.ok && !cancelled) {
            const data: SavedListingItem[] = await res.json();
            if (Array.isArray(data)) {
              setSavedListings(data);
              setFavorites(data.map((item) => item.id));
            }
          }
        } catch (e) {
          console.error('Error loading favorites from API:', e);
        } finally {
          if (!cancelled) setIsLoaded(true);
        }
      } else {
        try {
          const storedIds = localStorage.getItem('kleindeal_fav_ids');
          const storedItems = localStorage.getItem('kleindeal_fav_items');
          if (!cancelled) {
            setFavorites(storedIds ? JSON.parse(storedIds) : []);
            setSavedListings(storedItems ? JSON.parse(storedItems) : []);
          }
        } catch (e) {
          console.error('Error loading favorites from localStorage:', e);
        } finally {
          if (!cancelled) setIsLoaded(true);
        }
      }
    };

    loadFavorites();
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Persist guest favorites to localStorage only when not logged in
  useEffect(() => {
    if (!isLoaded || user) return;
    try {
      localStorage.setItem('kleindeal_fav_ids', JSON.stringify(favorites));
      localStorage.setItem('kleindeal_fav_items', JSON.stringify(savedListings));
    } catch (e) {
      console.error('Error saving favorites to localStorage:', e);
    }
  }, [favorites, savedListings, isLoaded, user]);

  const isFavorited = useCallback(
    (id: string) => favorites.includes(id),
    [favorites]
  );

  const toggleFavorite = useCallback(
    async (listing: SavedListingItem) => {
      const alreadyFav = favorites.includes(listing.id);

      if (user) {
        try {
          const res = await fetch('/api/favorites', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ listingId: listing.id }),
          });
          const data = await res.json();

          if (!res.ok) {
            showToast(data.error || 'Favorit konnte nicht aktualisiert werden.', 'error');
            return alreadyFav;
          }

          if (data.favorited) {
            setFavorites((prev) => (prev.includes(listing.id) ? prev : [...prev, listing.id]));
            setSavedListings((prev) => [listing, ...prev.filter((item) => item.id !== listing.id)]);
            showToast('✓ Zu deinen Favoriten hinzugefügt!', 'success');
            return true;
          } else {
            setFavorites((prev) => prev.filter((id) => id !== listing.id));
            setSavedListings((prev) => prev.filter((item) => item.id !== listing.id));
            showToast('Anzeige aus deinen Favoriten entfernt.', 'info');
            return false;
          }
        } catch {
          showToast('Verbindungsfehler beim Aktualisieren der Favoriten.', 'error');
          return alreadyFav;
        }
      }

      // Guest local browsing fallback
      if (alreadyFav) {
        setFavorites((prev) => prev.filter((id) => id !== listing.id));
        setSavedListings((prev) => prev.filter((item) => item.id !== listing.id));
        showToast('Anzeige aus deinen Favoriten entfernt.', 'info');
        return false;
      } else {
        setFavorites((prev) => [...prev, listing.id]);
        setSavedListings((prev) => [listing, ...prev.filter((item) => item.id !== listing.id)]);
        showToast('✓ Zu deinen Favoriten hinzugefügt!', 'success');
        return true;
      }
    },
    [favorites, showToast, user]
  );

  const removeFavorite = useCallback(
    async (id: string) => {
      if (user) {
        try {
          const res = await fetch('/api/favorites', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ listingId: id }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            showToast(data.error || 'Favorit konnte nicht entfernt werden.', 'error');
            return;
          }
        } catch {
          showToast('Verbindungsfehler beim Entfernen des Favoriten.', 'error');
          return;
        }
      }

      setFavorites((prev) => prev.filter((favId) => favId !== id));
      setSavedListings((prev) => prev.filter((item) => item.id !== id));
      showToast('Anzeige aus Favoriten entfernt.', 'info');
    },
    [showToast, user]
  );

  return (
    <FavoritesContext.Provider
      value={{
        favorites,
        savedListings,
        isFavorited,
        toggleFavorite,
        removeFavorite,
        favoritesCount: favorites.length,
      }}
    >
      {children}
    </FavoritesContext.Provider>
  );
}

export function useFavorites() {
  const context = useContext(FavoritesContext);
  if (!context) {
    throw new Error('useFavorites must be used within a FavoritesProvider');
  }
  return context;
}
