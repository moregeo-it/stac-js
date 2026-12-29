import {
  cogMediaTypes,
  copcMediaTypes,
  geotiffMediaTypes,
  isMediaType,
  svgMediaType,
  wozMediaTypes,
  zarrMediaTypes,
} from './mediatypes.js';
import { isObject, hasText } from './utils.js';
import Asset from './asset.js';
import STACHypermedia from './hypermedia.js';
import { getBest } from './locales.js';

/**
 * Class for STAC spec entities (Item, Catalog and Collection).
 *
 * Don't instantiate this class!
 *
 * @interface
 * @param {Object} data The STAC object
 * @param {string|null} absoluteUrl Absolute URL of the STAC object
 * @param {Object.<string, function>} keyMap Keys and functions that convert the values to stac-js objects.
 * @param {Array.<string>} privateKeys Keys that are private members of the stac-js objects (for cloning and export).
 */
class STAC extends STACHypermedia {
  constructor(data, absoluteUrl = null, keyMap = {}, privateKeys = []) {
    super(data, absoluteUrl, keyMap, privateKeys);
  }

  /**
   * Check whether this given object is a STAC entity
   * (i.e. an Item, a Catalog or a Collection).
   *
   * @returns {boolean} `true` if the object is a STAC entity, `false` otherwise.
   */
  get isSTAC() {
    return true;
  }

  /**
   * Returns a single temporal extent for the STAC entity.
   *
   * @returns {Array.<Date|null>|null}
   */
  getTemporalExtent() {
    return null;
  }

  /**
   * Returns the temporal extent(s) for the STAC entity.
   *
   * @returns {Array.<Array.<Date|null>>}
   */
  getTemporalExtents() {
    return [];
  }

  /**
   * Get the "best" link for a specific locale (with fallback).
   *
   * @param {string} locale
   * @param {?string} fallbackLocale
   * @returns {Link|null} The link with the given locale or null if not found.
   * @see {@link getBest}
   */
  getLocaleLink(locale, fallbackLocale = null) {
    let links = this.getStacLinksWithRel('alternate').filter((link) => hasText(link.hreflang));

    let available;
    if (Array.isArray(this.languages)) {
      available = this.languages.map((l) => l.code);
    } else {
      available = links.map((link) => link.hreflang);
    }

    let best = getBest(available, locale, fallbackLocale);
    return links.find((link) => link.hreflang === best) || null;
  }

  /**
   * Get the icons from the links in a STAC entity.
   *
   * @param {boolean} allowUndefined
   * @returns {Array.<Link>}
   */
  getIcons(allowUndefined = true) {
    return this.getLinksWithRels(['icon']).filter((img) => img.canBrowserDisplayImage(allowUndefined));
  }

  /**
   * Get the thumbnails from the assets and links in a STAC entity.
   *
   * If `browserOnly` is enabled and an asset can't be shown in a browser
   * (e.g. it is not served over HTTP/S) or is an SVG, its alternate assets are checked and
   * the first alternate asset that a browser can show is returned instead.
   * Such an asset is merged with the metadata of its parent asset (see
   * `Asset.fillAlternate`) and `getContext()` returns the parent asset.
   *
   * SVG images are sorted after raster images.
   *
   * @param {boolean} browserOnly - Return only images that can be shown in a browser natively (GIF/JPEG/PNG/WebP/AVIF/SVG + HTTP/S).
   * @param {string|null} prefer - If not `null` (default), prefers a role over the other. Either `thumbnail` or `overview`.
   * @param {boolean} includeGraphic - Also include assets with the role `graphic`.
   * @returns {Array.<STACReference>} Asset or Link
   */
  getThumbnails(browserOnly = true, prefer = null, includeGraphic = false) {
    let thumbnails = this.getAssets().filter(
      (asset) => asset.isPreview || (includeGraphic && asset.hasRole('graphic')),
    );
    // Get from links only if no assets are available as they should usually be the same as in assets
    if (thumbnails.length === 0) {
      thumbnails = this.getLinks().filter((link) => link.isPreview);
    }
    // Some old catalogs use just a asset key
    if (thumbnails.length === 0) {
      const thumbnail = this.getAsset('thumbnail');
      if (thumbnail) {
        thumbnails.push(thumbnail);
      }
    }
    const isSvg = (img) => img.isType(svgMediaType);
    if (browserOnly) {
      // Replace all images that can't be displayed in a browser with a
      // browser-displayable alternate asset (if available), remove them otherwise.
      // See https://github.com/radiantearth/stac-browser/issues/910
      thumbnails = thumbnails
        .map((img) => {
          if (img.canBrowserDisplayImage() && !isSvg(img)) {
            return img;
          } else if (img.isAsset) {
            const alternate = img.getAlternates(true).find((alt) => alt.canBrowserDisplayImage());
            if (alternate) {
              return alternate;
            }
          }
          return img.canBrowserDisplayImage() ? img : null;
        })
        .filter((img) => img !== null);
    }
    // Sort SVG images after raster images (two filters for a stable order)
    thumbnails = thumbnails.filter((img) => !isSvg(img)).concat(thumbnails.filter(isSvg));
    if (prefer && thumbnails.length > 1) {
      // Prefer one role over the other.
      // The two step approach with two filters ensures the same sort bevahiour across all browsers:
      // see https://github.com/radiantearth/stac-browser/issues/370
      let preferFilter = (img) => (Array.isArray(img.roles) && img.roles.includes(prefer)) || img.getKey() === prefer;
      thumbnails = thumbnails.filter(preferFilter).concat(thumbnails.filter((img) => !preferFilter(img)));
    }
    return thumbnails;
  }

  /**
   * Determines the default GeoTIFF/GeoZARR/COPC asset for visualization.
   *
   * @param {string} type The file type to look for, either `geotiff`, `geozarr` or `copc`.
   * @param {boolean} httpOnly Return only GeoTiffs that can be accessed via HTTP(S)
   * @param {boolean} optimizedOnly Return only optimized files (COG/WOZ)
   * @returns {Asset} Default asset to visualize or `null` if no suitable asset is found.
   * @see {rankGeoFiles}
   * @deprecated Use `getDefaultGeoFile(stac, ...)` from `ol-stac/util.js` instead.
   */
  getDefaultGeoFile(type, httpOnly = true, optimizedOnly = false) {
    let scores = this.rankGeoFiles(type, httpOnly, optimizedOnly);
    return scores[0]?.asset;
  }

  /**
   * Object with an asset and the corresponding score.
   *
   * @typedef {Object} AssetScore
   * @property {Asset} asset
   * @property {number} score
   */

  /**
   * A function that can influence the score.
   *
   * Returns a relative addition to the score.
   * Negative values subtract from the score.
   *
   * @callback STAC~rankGeoFiles
   * @param {Asset} asset The asset to calculate the score for.
   */

  /**
   * Ranks the GeoTiff/GeoZarr/COPC assets for visualization purposes.
   *
   * The score factors can be found below:
   * - Roles/Keys (by default) - if multiple roles apply only the highest score is added:
   *   - overview => +3
   *   - thumbnail => +2
   *   - visual => +2
   *   - data => +1
   *   - none of the above => no change
   * - Other factors:
   *   - media type is COG/WOZ: +2 (if optimizedOnly = false), COPC is always optimized
   *   - has RGB bands: +1
   *   - additionalCriteria: +/- a custom value
   *
   * If `httpOnly` is enabled and an asset can't be accessed via HTTP(S),
   * its alternate assets are checked and the first suitable alternate asset
   * is ranked instead. Such an asset is merged with the metadata of its
   * parent asset (see `Asset.fillAlternate`) and `getContext()` returns the
   * parent asset.
   *
   * @param {string} type The file type to rank for, either `geotiff`, `geozarr` or `copc`.
   * @param {boolean} httpOnly Return only GeoTiffs that can be accessed via HTTP(S)
   * @param {boolean} optimizedOnly Return only optimized files (COG/WOZ)
   * @param {Object.<string, number>} roleScores Roles (and keys) considered for the scoring. They key is the role name, the value is the score. Higher is better. Defaults to the roles and scores detailed above. An empty object disables role-based scoring.
   * @param {STAC~rankGeoFiles} additionalCriteria A function to customize the score by adding/subtracting.
   * @returns {Array.<AssetScore>} GeoTiff/GeoZarr/COPC assets sorted by score in descending order.
   * @deprecated Use `getDefaultGeoFile(stac, ...)` from `ol-stac/util.js` instead.
   */
  rankGeoFiles(type, httpOnly = true, optimizedOnly = false, roleScores = null, additionalCriteria = null) {
    const mediaTypes = {
      geotiff: geotiffMediaTypes,
      geozarr: zarrMediaTypes,
      copc: copcMediaTypes,
    };
    const optimizedTypes = {
      geotiff: cogMediaTypes,
      geozarr: wozMediaTypes,
      copc: copcMediaTypes,
    };
    if (!(type in mediaTypes)) {
      return [];
    }
    if (!isObject(roleScores)) {
      roleScores = {
        data: 1,
        visual: 2,
        thumbnail: 2,
        overview: 3,
      };
    }
    let scores = [];
    let assets = this.getAssetsByTypes(mediaTypes[type]);
    if (httpOnly) {
      const isUsable = (asset) => asset.isHTTP && (!optimizedOnly || asset.isType(optimizedTypes[type]));
      // Replace all assets that can't be accessed via HTTP(S) with a
      // suitable alternate asset (if available), remove them otherwise.
      // See https://github.com/radiantearth/stac-browser/issues/910
      assets = assets
        .map((asset) => {
          if (isUsable(asset)) {
            return asset;
          }
          return asset.getAlternates(true).find(isUsable) || null;
        })
        .filter((asset) => asset !== null);
    }
    let roles = Object.entries(roleScores);
    for (let asset of assets) {
      let score = 0;
      if (roles.length > 0) {
        let result = roles
          .filter(([role]) => asset.hasRole(role, true)) // Remove all roles that don't exist in the asset
          .map(([, value]) => value); // Map to the scores
        if (result.length > 0) {
          score += Math.max(...result); // Add the highest of the scores
        }
      }
      if (!optimizedOnly && asset.isType(optimizedTypes[type])) {
        score += 2;
      }
      if (asset.findVisualBands()) {
        score += 1;
      }
      if (typeof additionalCriteria === 'function') {
        score += additionalCriteria(asset);
      }

      scores.push({ asset, score });
    }
    scores.sort((a, b) => b.score - a.score);
    return scores;
  }

  /**
   * The single-band assets for RGB composites.
   *
   * @typedef {Object} VisualAssets
   * @property {Band} red The red band with its index
   * @property {Band} green The green band with its index
   * @property {Band} blue The blue band with its index
   */

  /**
   * Find the single-band assets for RGB.
   *
   * @returns {VisualAssets|null} Object with the RGB bands or null
   */
  findVisualAssets() {
    let rgb = {
      red: null,
      green: null,
      blue: null,
    };
    let names = Object.keys(rgb);
    let assets = this.getAssets();
    for (let asset of assets) {
      let result = asset.findBand(names, 'eo:common_name');
      if (result) {
        rgb[result['eo:common_name']] = asset;
      }
    }
    let complete = Object.values(rgb).every((o) => o !== null);
    return complete ? rgb : null;
  }

  /**
   * Returns the asset with the given key.
   *
   * @param {string} key The asset key.
   * @returns {Asset|null} The matching asset, or `null` if not found.
   */
  getAsset(key) {
    if (!(this.isItem || this.isCollection) || !isObject(this.assets)) {
      return null;
    }
    return this.assets[key] instanceof Asset ? this.assets[key] : null;
  }

  /**
   * Returns all assets as an array.
   *
   * @returns {Array.<Asset>} An array of all assets.
   */
  getAssets() {
    if (!(this.isItem || this.isCollection) || !isObject(this.assets)) {
      return [];
    }
    return Object.values(this.assets).filter((asset) => asset instanceof Asset);
  }

  /**
   * Returns all assets that contain at least one of the given roles.
   *
   * @param {string|Array.<string>} roles One or more roles.
   * @param {boolean} includeKey Also returns `true` if the asset key equals to one of the given roles.
   * @returns {Array.<Asset>} The assets with the given roles.
   */
  getAssetsWithRoles(roles, includeKey = false) {
    return this.getAssets().filter((asset) => asset.hasRole(roles, includeKey));
  }

  /**
   * Returns the first asset that contains the given role.
   *
   * @param {string} role The role to search for.
   * @param {boolean} includeKey If `true`, also matches when the asset key equals the role.
   * @returns {Asset|null} The first matching asset, or `null` if none found.
   */
  getAssetWithRole(role, includeKey = false) {
    let assets = this.getAssetsWithRoles([role], includeKey);
    return assets[0] || null;
  }

  /**
   * Returns all assets whose media type matches one of the given types.
   *
   * @param {Array.<string>} types The media types to filter by.
   * @returns {Array.<Asset>} The matching assets.
   */
  getAssetsByTypes(types) {
    return this.getAssets().filter((asset) => isMediaType(asset.type, types));
  }

  /**
   * @deprecated Use `is` instead.
   * @param {*} other
   * @returns {boolean}
   */
  equals(other) {
    return this.is(other);
  }

  /**
   * Checks whether another object is the same STAC entity as this one.
   *
   * It doesn't check for deep equality, but whether they are likely the same entity based on their type and id/URL.
   *
   * @param {*} other
   * @returns {boolean}
   */
  is(other) {
    if (this === other) {
      return true;
    }
    if (!(other instanceof STAC)) {
      return false;
    }
    if (this.getObjectType() !== other.getObjectType()) {
      return false;
    }
    if (this.id && this.id === other.id) {
      return true;
    } else if (this.absoluteUrl && this.absoluteUrl === other.absoluteUrl) {
      return true;
    }
    return false;
  }

  /**
   * Checks whether a specific extension is implemented.
   *
   * The pattern can contain `*` as a wildcard, e.g. for version numbers.
   *
   * @param {string} pattern The extension URI to check for.
   * @returns {boolean} `true` if the extension is implemented, `false` otherwise.
   */
  supportsExtension(pattern) {
    if (!Array.isArray(this.stac_extensions)) {
      return false;
    }
    let regexp = new RegExp('^' + pattern.replaceAll('*', '[^/]+') + '$');
    return this.stac_extensions.some((uri) => regexp.test(uri));
  }
}

export default STAC;
