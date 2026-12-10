# Ybbstal snowline

Experimental snowline, precipitation-type and fresh-snow forecast for the Ybbstal around Hollenstein an der Ybbs.

- `index.html`: snowline forecast for Hollenstein (5 models, station-corrected), 6-hour table, stations, ECMWF 10-day outlook, your own Ecowitt stations.
- `map.html`: terrain map with rain / snow / fresh snow, and vertical cross-sections along and across the valley.
- `data/`: terrain grid (Copernicus GLO-30 DEM, ~55 m) and the cross-section lines. Built once with `scripts/make_terrain.py` and `scripts/make_sections.py`.
- `scripts/archive.py` + `.github/workflows/archive.yml`: every 6 hours, saves model forecasts, the C-LAEF grid and station data to the `archive` branch as training data for a later statistical correction (MOS).

Both pages load live data in the browser (Open-Meteo, GeoSphere Austria Data Hub, lawinen.at, Ecowitt). Nothing needs a server.

Data: Open-Meteo (CC BY 4.0) with GeoSphere Austria, DWD and ECMWF models; GeoSphere Austria Data Hub (CC BY 4.0); avalanche warning service / Hydrographischer Dienst Niederösterreich via lawinen.at; Copernicus GLO-30 DEM (ESA). Not an official forecast.
