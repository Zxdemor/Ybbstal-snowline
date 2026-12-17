# Ybbstal snowline

Experimental snowline, precipitation-type and fresh-snow forecast for the Ybbstal around Hollenstein an der Ybbs.

- `index.html`: snowline forecast for Hollenstein (5 models, station-corrected), 6-hour table, stations, ECMWF 10-day outlook, your own Ecowitt stations.
- `core.js`: shared data loading and physics (snow chance after Jennings et al. 2018, station correction, melting cooling) used by both pages.
- `map.html`: terrain map with rain / snow / fresh snow, and vertical cross-sections along and across the valley.
- `data/`: terrain grid (Copernicus GLO-30 DEM, ~55 m) and the cross-section lines. Built once with `scripts/make_terrain.py` and `scripts/make_sections.py`.
- `data/sun_MM.png` (October–May) and `data/sun_bands.json`: terrain sun and shade per map point and month (sun hours, direct sun relative to flat open land, sky view). Built once with `scripts/make_sun.py` (+ `scripts/sun.c`, needs gcc) from the same DEM tiles.
- `data/forest.png`: tree cover per map point from ESA WorldCover 2021, built once with `scripts/make_forest.py`.
- `scripts/archive.py` + `.github/workflows/archive.yml`: every 3 hours, converts DWD MOSMIX for Hollenstein/Königsberg and Lunz to `latest/mosmix.json` on the `archive` branch (read by the pages), and archives model forecasts, the C-LAEF grid and station data as training data for a later statistical correction (MOS).

Both pages load live data in the browser (Open-Meteo, GeoSphere Austria Data Hub incl. INCA nowcast, lawinen.at, Ecowitt, webcams); DWD MOSMIX comes via the archive branch. Nothing needs a server.

Data: Open-Meteo (CC BY 4.0) with GeoSphere Austria, DWD and ECMWF models; GeoSphere Austria Data Hub (CC BY 4.0); avalanche warning service / Hydrographischer Dienst Niederösterreich via lawinen.at; Copernicus GLO-30 DEM (ESA). Not an official forecast.
