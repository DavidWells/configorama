/**
 * A set of config paths (arrays of object keys and array indices), stored one segment per
 * level so a tree walk can test membership as it descends instead of building a key string
 * per leaf. Segments compare like JSON.stringify(path) keys did: by value and type, so the
 * index 0 and the key '0' are different paths.
 */

/**
 * @typedef {Object} PathSetNode
 * @property {Map<string|number, PathSetNode>|null} children
 * @property {boolean} member - This exact path was added
 */

class PathSet {
  constructor() {
    /** @type {PathSetNode} */
    this.root = { children: null, member: false }
  }

  /** @param {(string|number)[]} path */
  add(path) {
    let node = this.root
    for (let i = 0; i < path.length; i++) {
      if (!node.children) node.children = new Map()
      let next = node.children.get(path[i])
      if (!next) {
        next = { children: null, member: false }
        node.children.set(path[i], next)
      }
      node = next
    }
    node.member = true
  }

  /**
   * @param {(string|number)[]} path
   * @returns {boolean}
   */
  has(path) {
    /** @type {PathSetNode|undefined} */
    let node = this.root
    for (let i = 0; i < path.length && node; i++) node = PathSet.child(node, path[i])
    return !!node && node.member
  }

  /**
   * The node for `path + [key]` given the node for `path` (undefined: nothing added below it).
   * @param {PathSetNode|undefined} node
   * @param {string|number} key
   * @returns {PathSetNode|undefined}
   */
  static child(node, key) {
    return node && node.children ? node.children.get(key) : undefined
  }
}

module.exports = { PathSet }
