var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/is-my-ip-valid/index.js
var require_is_my_ip_valid = __commonJS({
  "node_modules/is-my-ip-valid/index.js"(exports, module) {
    var reIpv4FirstPass = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
    var reSubnetString = /\/\d{1,3}(?=%|$)/;
    var reForwardSlash = /\//;
    var reZone = /%.*$/;
    var reBadCharacters = /([^0-9a-f:/%])/i;
    var reBadAddress = /([0-9a-f]{5,}|:{3,}|[^:]:$|^:[^:]|\/$)/i;
    function validate4(input) {
      if (!reIpv4FirstPass.test(input)) return false;
      var parts = input.split(".");
      if (parts.length !== 4) return false;
      if (parts[0][0] === "0" && parts[0].length > 1) return false;
      if (parts[1][0] === "0" && parts[1].length > 1) return false;
      if (parts[2][0] === "0" && parts[2].length > 1) return false;
      if (parts[3][0] === "0" && parts[3].length > 1) return false;
      var n0 = Number(parts[0]);
      var n1 = Number(parts[1]);
      var n2 = Number(parts[2]);
      var n3 = Number(parts[3]);
      return n0 >= 0 && n0 < 256 && n1 >= 0 && n1 < 256 && n2 >= 0 && n2 < 256 && n3 >= 0 && n3 < 256;
    }
    function validate6(input) {
      var withoutSubnet = input.replace(reSubnetString, "");
      var hasSubnet = input.length !== withoutSubnet.length;
      if (hasSubnet) return false;
      if (!hasSubnet) {
        if (reForwardSlash.test(input)) return false;
      }
      var withoutZone = withoutSubnet.replace(reZone, "");
      var lastPartSeparator = withoutZone.lastIndexOf(":");
      if (lastPartSeparator === -1) return false;
      var lastPart = withoutZone.substring(lastPartSeparator + 1);
      var hasV4Part = validate4(lastPart);
      var address = hasV4Part ? withoutZone.substring(0, lastPartSeparator + 1) + "1234:5678" : withoutZone;
      if (reBadCharacters.test(address)) return false;
      if (reBadAddress.test(address)) return false;
      var halves = address.split("::");
      if (halves.length > 2) return false;
      if (halves.length === 2) {
        var first = halves[0] === "" ? [] : halves[0].split(":");
        var last = halves[1] === "" ? [] : halves[1].split(":");
        var remainingLength = 8 - (first.length + last.length);
        if (remainingLength <= 0) return false;
      } else {
        if (address.split(":").length !== 8) return false;
      }
      return true;
    }
    function validate(input) {
      return validate4(input) || validate6(input);
    }
    module.exports = function validator(options) {
      if (!options) options = {};
      if (options.version === 4) return validate4;
      if (options.version === 6) return validate6;
      if (options.version == null) return validate;
      throw new Error("Unknown version: " + options.version);
    };
    module.exports["__all_regexes__"] = [
      reIpv4FirstPass,
      reSubnetString,
      reForwardSlash,
      reZone,
      reBadCharacters,
      reBadAddress
    ];
  }
});

// node_modules/sandhands/dist/Sandhands.js
var require_Sandhands = __commonJS({
  "node_modules/sandhands/dist/Sandhands.js"(exports) {
    function r(t2, e2) {
      if (void 0 === e2 && (e2 = false), "object" == typeof t2 && null !== t2) {
        if (Array.isArray(t2)) {
          for (var n2 = 0; n2 < t2.length; n2++) {
            var o2 = t2[n2];
            if (true === e2 && (o2 = r(o2, true)), null !== o2) return o2;
          }
          return null;
        }
        for (var a2 = Object.values(t2), i2 = 0; i2 < a2.length; i2++) {
          var l2 = a2[i2];
          if (true === e2 && (l2 = r(l2, true)), null !== l2) return l2;
        }
        return null;
      }
      return t2;
    }
    function t(r2, t2, e2, n2) {
      if (!Array.isArray(t2)) return "Expected Array";
      var o2 = n2.firstAsStandard, a2 = n2.strict, i2 = n2.minLength, l2 = n2.maxLength, s2 = n2.length;
      e2 === Array && (e2 = [], n2.hasOwnProperty("strict") || (a2 = false));
      var f2 = [].concat(e2);
      if (n2.hasOwnProperty("firstAsStandard") || n2.hasOwnProperty("standard") || 1 !== e2.length || (o2 = true), true === n2.firstAsStandard && n2.hasOwnProperty("standard")) throw new Error("Cannot both specify standard manually and set firstAsStandard to true.");
      var u2 = true === o2 || n2.hasOwnProperty("standard"), c2 = n2.standard || null;
      if (true === o2) {
        if (e2.length < 1) throw new Error("Missing First Array Value for First As Standard");
        c2 = f2.splice(0, 1)[0];
      }
      if (!n2.hasOwnProperty("minLength") && (f2.length > 0 || true === u2) && (i2 = 1), "number" == typeof i2 && t2.length < i2) return "Array Too Short";
      if (n2.hasOwnProperty("maxLength") && t2.length > l2) return "Array Too Long";
      if (n2.hasOwnProperty("length") && t2.length !== s2) return "Incorrect Array Length";
      var p2 = [];
      return Array.prototype.forEach.call(t2, function(t3, n3) {
        if (f2.hasOwnProperty(n3)) {
          var o3 = r2(t3, e2[n3]);
          null !== o3 && (p2[n3] = o3);
        } else if (u2) {
          var i3 = r2(t3, c2);
          null !== i3 && (p2[n3] = i3);
        } else true === a2 && (p2[n3] = "Invalid Index #" + n3);
      }), true === a2 && f2.forEach(function(r3, e3) {
        Object.prototype.hasOwnProperty.call(t2, e3) || (p2[e3] = "Missing Index #" + e3);
      }), p2.length < 1 ? null : p2;
    }
    var e = Object.freeze(["equalTo", "validate", "nullable"]);
    var n = /* @__PURE__ */ new Map([[String, Object.freeze(["trimmed", "regex", "minLength", "maxLength", "length", "allowed", "banned", "lowercase", "uppercase", "email", "whitespace"])], [Number, Object.freeze(["allowNaN", "finite", "min", "max", "even", "odd", "integer"])]]);
    Object.defineProperties(n, { set: { get: function() {
      throw new Error("cannot Modify");
    }, configurable: false }, delete: { get: function() {
      throw new Error("cannot Modify");
    }, configurable: false } }), Object.freeze(n);
    var o = Object.freeze(["strict", "standard", "allOptional", "optionalProps", "bannedProps", "class"]);
    var a = Object.freeze(["strict", "firstAsStandard", "minLength", "maxLength", "length", "standard"]);
    var i = Object.freeze([]);
    var l = Object.freeze({ universal: e, primitives: n, object: o, array: a, function: i });
    function s(r2, t2, e2) {
      return e2.indexOf(r2) === t2;
    }
    var f = { email: { _: String, email: true, lowercase: true }, username: { _: String, regex: /^[a-zA-Z\-0-9]+$/, trimmed: true, minLength: 3, lowercase: true, validate: [function(r2) {
      return !r2.startsWith("-") || "Username cannot begin with a dash";
    }, function(r2) {
      return !r2.endsWith("-") || "Username cannot end with a dash";
    }, function(r2) {
      return !r2.includes("--") || "Username cannot include consecutive dashes";
    }] }, password: { _: String, minLength: 8 }, zipCode: { _: String, regex: /(^\d{5}$)|(^\d{5}-\d{4}$)/ } };
    try {
      u = require_is_my_ip_valid()();
      f.IP = { _: String, validate: function(r2) {
        return u(r2);
      } };
    } catch (r2) {
    }
    var u;
    function c(r2) {
      if ("string" == typeof r2) {
        if (!f.hasOwnProperty(r2)) throw new Error('Custom Format "' + r2 + '" Not Found');
        return f[r2];
      }
      return r2;
    }
    function p() {
      return (p = Object.assign || function(r2) {
        for (var t2 = 1; t2 < arguments.length; t2++) {
          var e2 = arguments[t2];
          for (var n2 in e2) Object.prototype.hasOwnProperty.call(e2, n2) && (r2[n2] = e2[n2]);
        }
        return r2;
      }).apply(this, arguments);
    }
    function h(r2, t2) {
      return (h = Object.setPrototypeOf || function(r3, t3) {
        return r3.__proto__ = t3, r3;
      })(r2, t2);
    }
    function d() {
      if ("undefined" == typeof Reflect || !Reflect.construct) return false;
      if (Reflect.construct.sham) return false;
      if ("function" == typeof Proxy) return true;
      try {
        return Date.prototype.toString.call(Reflect.construct(Date, [], function() {
        })), true;
      } catch (r2) {
        return false;
      }
    }
    function y(r2, t2, e2) {
      return (y = d() ? Reflect.construct : function(r3, t3, e3) {
        var n2 = [null];
        n2.push.apply(n2, t3);
        var o2 = new (Function.bind.apply(r3, n2))();
        return e3 && h(o2, e3.prototype), o2;
      }).apply(null, arguments);
    }
    var w = Object.freeze(function() {
    });
    function O() {
      var t2 = q.apply(void 0, [].slice.call(arguments)), e2 = r(t2, true);
      if (null !== e2) {
        var n2 = new Error(e2);
        throw n2.sanitationDetails = t2, n2;
      }
      return true;
    }
    function m() {
      return null === q.apply(void 0, [].slice.call(arguments));
    }
    var g = (function() {
      function r2() {
        var r3 = T.apply(void 0, [].slice.call(arguments));
        L(r3), this.format = p({}, r3.options || {}, { _: r3.format || w });
      }
      var t2 = r2.prototype;
      return t2.setOptions = function(r3) {
        if ("object" != typeof r3 || null === r3) throw new Error("Options must be an object");
        r3.hasOwnProperty("_") && console.warn('Warning: Setting the primary format (the "_" property) through the setOptions, this could cause unintended behavior.'), Object.assign(this.format, r3);
      }, t2.setOption = function(r3, t3) {
        if ("string" != typeof r3) throw new Error("option name must be a string");
        this.format[r3] = t3;
      }, t2.getOption = function(r3) {
        if ("string" != typeof r3) throw new Error("option name must be a string");
        return this.format[r3];
      }, t2.details = function(r3) {
        return V(r3, this.format);
      }, t2.valid = function(r3) {
        return m(r3, this.format);
      }, t2.sanitize = function(r3) {
        return O(r3, this.format);
      }, t2.Or = function() {
        throw [].slice.call(arguments), new Error("This feature has been temporarily disabled.");
      }, t2.And = function() {
        throw [].slice.call(arguments), new Error("This feature has been temporarily disabled.");
      }, t2.Not = function() {
        throw [].slice.call(arguments), new Error("This feature has been temporarily disabled.");
      }, r2;
    })();
    var v = ["details", "valid", "sanitize"];
    var b = { get: function(r2, t2) {
      if (r2 === P) return P[t2];
      if (!(r2 instanceof g)) throw new Error("Expected Format Instance");
      if ("constructor" === t2) throw new Error("Cannot retrieve the contructor");
      if ("format" === t2) return r2.format;
      if ("function" == typeof r2[t2]) {
        var e2 = r2[t2];
        return v.includes(t2) ? e2.bind(r2) : function() {
          return e2.apply(r2, [].slice.call(arguments)), new Proxy(r2, b);
        };
      }
      return function() {
        var e3 = [].slice.call(arguments), n2 = !(e3.length > 0) || e3[0];
        return r2.format[t2] = n2, new Proxy(r2, b);
      };
    }, construct: function(r2, t2) {
      return P.apply(void 0, t2);
    } };
    function P() {
      var r2 = [].slice.call(arguments);
      if (r2.length < 1) throw new Error("Must supply a format.");
      return new Proxy(y(g, r2), b);
    }
    var E = new Proxy(P, b);
    function x(r2) {
      if ("object" == typeof r2 && null !== r2) {
        if (r2 instanceof g) return x(r2.format);
        if (r2.hasOwnProperty("_")) return p({}, r2, { _: x(r2._) });
        var t2 = Array.isArray(r2) ? [] : {};
        return Object.entries(r2).forEach(function(r3) {
          t2[r3[0]] = x(r3[1]);
        }), t2;
      }
      return r2;
    }
    function A(r2, t2, e2) {
      void 0 === e2 && (e2 = {});
      for (var n2 = Object.assign({}, e2), o2 = [], a2 = [], i2 = [], l2 = true, f2 = 0; l2; ) {
        for (l2 = false; t2 instanceof g; ) if (t2 = x(t2), l2 = true, ++f2 >= 100) throw new Error("Max loop size exceeded");
        for (; "string" == typeof t2; ) if (t2 = c(t2), l2 = true, ++f2 >= 100) throw new Error("Max loop size exceeded");
        for (; F(t2); ) if (delete (n2 = Object.assign({}, t2, n2))._, t2 = t2._, l2 = true, ++f2 >= 100) throw new Error("Max loop size exceeded");
      }
      if (n2.hasOwnProperty("_or")) {
        var u2 = n2._or;
        o2.includes(u2) || (Array.isArray(u2) ? o2 = o2.concat(u2).filter(s) : o2.push(u2)), delete n2._or;
      }
      if (n2.hasOwnProperty("_and")) {
        var p2 = n2._and;
        a2.includes(p2) || (Array.isArray(p2) ? a2 = a2.concat(p2).filter(s).map(function(t3) {
          return r2(t3);
        }) : a2.push(p2)), delete n2._and;
      }
      if (n2.hasOwnProperty("_not")) {
        var h2 = n2._not;
        i2.includes(h2) || (Array.isArray(h2) ? i2 = i2.concat(h2).filter(s).map(function(t3) {
          return r2(t3);
        }) : i2.push(h2)), delete n2._not;
      }
      if ((o2.length > 0) + (a2.length > 0) + (i2.length > 0) > 1) throw new Error("Cannot use more than one boolean logic condition of differing kinds at the same depth, Total ORFormats: " + o2.length + ", Total ANDFormats: " + a2.length + ", total NOTFormats: " + i2.length);
      return { options: n2, format: t2, ORFormats: o2, ANDFormats: a2, NOTFormats: i2 };
    }
    function F(r2) {
      return "object" == typeof r2 && null !== r2 && !Array.isArray(r2) && r2.hasOwnProperty("_");
    }
    function j(r2) {
      var t2 = r2.strict, e2 = r2.optionalProps, n2 = r2.allOptional, o2 = r2.bannedProps, a2 = r2.class;
      return r2.hasOwnProperty("strict") && "boolean" != typeof t2 ? "Invalid Strict Option" : r2.hasOwnProperty("allOptional") && "boolean" != typeof n2 ? "Invalid All Optional Option" : !r2.hasOwnProperty("optionalProps") || Array.isArray(e2) && !e2.some(function(r3) {
        return "string" != typeof r3;
      }) ? !r2.hasOwnProperty("bannedProps") || Array.isArray(o2) && !o2.some(function(r3) {
        return "string" != typeof r3;
      }) ? r2.hasOwnProperty("class") && "object" != typeof a2 && "function" != typeof a2 ? "A class must be a function or an object" : null : "Banned Props must be an array of strings" : "Optional Props must be an array of strings";
    }
    var N = [String, Number, Boolean, null, void 0];
    var I = /* @__PURE__ */ new Map([[String, function(r2) {
      var t2 = r2.regex, e2 = r2.minLength, n2 = r2.length, o2 = r2.allowed, a2 = r2.banned, i2 = r2.lowercase, l2 = r2.uppercase, s2 = r2.email, f2 = r2.whitespace, u2 = r2.trimmed;
      return r2.hasOwnProperty("email") && "boolean" != typeof s2 ? "Invalid Email Option" : r2.hasOwnProperty("minLength") && ("number" != typeof e2 || !isFinite(e2) || e2 < 0) ? "Invalid Minimum Length Option" : r2.hasOwnProperty("maxLength") && ("number" != typeof r2.maxLength || !isFinite(r2.maxLength) || r2.maxLength < 0) ? "Invalid Maximum Length Option" : r2.hasOwnProperty("length") && ("number" != typeof n2 || !isFinite(n2) || n2 < 0) ? "Invalid Length Option" : r2.hasOwnProperty("allowed") && ("string" != typeof o2 || o2.length < 1) ? "Invalid Allowed Option" : r2.hasOwnProperty("banned") && ("string" != typeof a2 || a2.length < 1) ? "Invalid Banned Option" : r2.hasOwnProperty("lowercase") && "boolean" != typeof i2 || r2.hasOwnProperty("uppercase") && "boolean" != typeof l2 ? "Invalid Lowercase Option" : r2.hasOwnProperty("whitespace") && "boolean" != typeof f2 ? "Invalid Whitespace Option" : !r2.hasOwnProperty("regex") || t2 instanceof RegExp ? r2.hasOwnProperty("trimmed") && "boolean" != typeof u2 ? "Invalid Trimmed Option" : r2.hasOwnProperty("AllOptional") && "boolean" != typeof r2.allOptionsOptional ? "Invalid All Optional Option" : null : "Invalid Regex Option";
    }], [Number, function(r2) {
      var t2 = r2.allowNaN, e2 = r2.finite, n2 = r2.min, o2 = r2.max, a2 = r2.even, i2 = r2.odd;
      return r2.hasOwnProperty("allowNaN") && "boolean" != typeof t2 ? "Invalid AllowNaN Option" : r2.hasOwnProperty("finite") && "boolean" != typeof e2 ? "Invalid Finite Option" : r2.hasOwnProperty("min") && "number" != typeof n2 && !isFinite(n2) ? "Invalid Min Option" : !r2.hasOwnProperty("max") || "number" == typeof o2 && isFinite(o2) ? r2.hasOwnProperty("even") && "boolean" != typeof a2 ? "Invalid Even Option" : r2.hasOwnProperty("odd") && "boolean" != typeof i2 ? "Invalid Odd Option" : null : "Invalid Max Option";
    }]]);
    var _ = /* @__PURE__ */ new Map([[String, "String"], [Number, "Number"], [Boolean, "Boolean"], [null, "Null"], [void 0, "Undefined"], [Function, "Function"]]);
    function L(r2) {
      var t2 = r2.format, e2 = r2.options;
      if ("object" != typeof e2 || null === e2) return "Options are not an Object";
      var n2 = [], o2 = "Internal Error";
      if (N.includes(t2)) {
        if (o2 = _.get(t2), l.primitives.has(t2) && (n2 = l.primitives.get(t2)), I.has(t2)) {
          var a2 = I.get(t2)(e2);
          if (null !== a2) return a2;
        }
      } else if (Array.isArray(t2) || t2 === Array) o2 = "Array", n2 = l.array;
      else if ("object" == typeof t2 && null !== t2 || t2 === Object) {
        o2 = "Object", n2 = l.object;
        var i2 = j(e2);
        if (null !== i2) return i2;
      } else if ("function" == typeof t2 || t2 === Function) {
        o2 = "Function", n2 = l.function.concat(l.object);
        var s2 = j(e2) || null;
        if (null !== s2) return s2;
      } else if (t2 !== w) return "Invalid Format";
      if (e2.hasOwnProperty("validate") && "function" != typeof e2.validate) return "Expected a function for the validation option";
      if (e2.hasOwnProperty("nullable") && "boolean" != typeof e2.nullable) return "Expected a boolean for the nullable option";
      n2 = n2.concat(l.universal);
      var f2 = Object.keys(e2).filter(function(r3) {
        return !n2.includes(r3);
      });
      return f2.length > 0 ? 'Invalid Option "' + f2[0] + '" for Format ' + o2 : null;
    }
    function M(r2) {
      var t2 = r2.options;
      if ("object" != typeof t2 || null === t2) throw new Error("Options Invalid");
      var e2 = L(r2);
      if (null !== e2) {
        var n2 = new Error(e2);
        throw n2.inlineOptions = r2, n2;
      }
      return true;
    }
    function T() {
      var r2 = [].slice.call(arguments);
      if (r2.length < 1) throw new Error("Must specify a format");
      var t2 = A.apply(void 0, [T].concat(r2));
      try {
        M(t2);
      } catch (r3) {
        throw r3;
      }
      return t2;
    }
    function S(r2, t2, e2, n2) {
      var o2 = n2.strict;
      e2 === Object && (e2 = {}, "boolean" != typeof o2 && (o2 = false));
      var a2 = {}, i2 = n2.standard, l2 = n2.allOptional, s2 = n2.optionalProps, f2 = void 0 === s2 ? [] : s2, u2 = n2.bannedProps, c2 = void 0 === u2 ? [] : u2, p2 = n2.class;
      if (n2.hasOwnProperty("class")) {
        var h2 = p2.constructor.name;
        if (!(t2 instanceof p2)) return "Expected a member of the provided class" + ("string" == typeof h2 && h2.length > 1 ? ' "' + h2 + '"' : "");
      }
      "boolean" != typeof o2 && n2.hasOwnProperty("standard") && (o2 = false), "boolean" != typeof o2 && (o2 = true);
      var d2 = Object.keys(t2);
      return (true === o2 || n2.hasOwnProperty("standard")) && d2.forEach(function(o3) {
        if (!e2.hasOwnProperty(o3)) if (n2.hasOwnProperty("standard")) {
          var l3 = r2(t2[o3], i2);
          null !== l3 && (a2[o3] = l3);
        } else a2[o3] = 'Invalid Property "' + o3 + '"';
      }), n2.hasOwnProperty("bannedProps") && c2.forEach(function(r3) {
        t2.hasOwnProperty(r3) && !a2[r3] && (a2[r3] = 'Invalid Property "' + r3 + '"');
      }), Object.entries(e2).forEach(function(e3) {
        var n3 = e3[0], i3 = e3[1];
        if (!a2[n3]) {
          var s3 = T(i3);
          i3 = s3.format;
          var u3 = s3.options;
          if (Object.prototype.hasOwnProperty.call(t2, n3)) {
            var c3 = r2(t2[n3], i3, u3);
            null !== c3 && (a2[n3] = c3);
          } else true === l2 || true !== o2 || "string" != typeof n3 || f2.includes(n3) || (a2[n3] = "Property " + n3 + " Required");
        }
      }), Object.keys(a2).length < 1 ? null : a2;
    }
    var R = /* @__PURE__ */ new Map([[String, { minLength: 1 }], [Number, { allowNaN: false, finite: true }], [Boolean, {}], [null, {}], [void 0, {}], [Array, {}], [Object, {}]]);
    var z = /^(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/;
    function C(r2, t2, e2) {
      var n2 = e2.ORFormats, o2 = e2.ANDFormats, a2 = e2.NOTFormats, i2 = e2.options, l2 = e2.format;
      if (a2.length > 0) {
        for (var s2 = 0, f2 = a2.length; s2 < f2; s2++) if (null === r2(t2, a2[s2])) return "Something was NOT allowed";
      }
      if (o2.length > 0) for (var u2 = 0, c2 = o2.length; u2 < c2; u2++) {
        var p2 = r2(t2, o2[u2]);
        if (null !== p2) return p2;
      }
      var h2 = r2(t2, l2, i2);
      if (null === h2) return null;
      if (n2.length > 0) {
        for (var d2 = 0, y2 = n2.length; d2 < y2; d2++) if (null === r2(t2, n2[d2])) return null;
        return h2;
      }
      throw new Error("Function not supposed to reach the end");
    }
    function D(r2, t2, e2, n2) {
      return "function" != typeof t2 ? "Expected Function" : null;
    }
    function k(r2, t2) {
      if (r2 === t2) return true;
      if (typeof r2 != typeof t2) return false;
      if (B(r2) || B(t2)) return r2 === t2;
      if (Object.getPrototypeOf(r2) !== Object.getPrototypeOf(t2)) return false;
      if ("function" == typeof r2 && r2.toString() !== t2.toString()) return false;
      for (var e2 in r2) {
        if (!(e2 in t2)) return false;
        if (!k(r2[e2], t2[e2])) return false;
      }
      for (var n2 in t2) if (!(n2 in r2)) return false;
      return true;
    }
    function B(r2) {
      return r2 !== Object(r2);
    }
    var U = /* @__PURE__ */ new Map([[String, function(r2, t2) {
      var e2 = t2.regex, n2 = t2.minLength, o2 = t2.maxLength, a2 = t2.length, i2 = t2.allowed, l2 = t2.banned, s2 = t2.lowercase, f2 = t2.uppercase, u2 = t2.email, c2 = t2.whitespace, p2 = t2.trimmed;
      if ("string" != typeof r2) return "Expected String";
      if (t2.hasOwnProperty("email") && true === u2 && !z.test(r2)) return "Email Invalid";
      if (t2.hasOwnProperty("minLength") && r2.length < n2) return "Too short";
      if (t2.hasOwnProperty("maxLength") && r2.length > o2) return "Too long";
      if (t2.hasOwnProperty("length") && r2.length != a2) return "Incorrect Length";
      if (t2.hasOwnProperty("allowed")) {
        var h2 = Array.from(r2).find(function(r3) {
          return !i2.includes(r3);
        });
        if (h2) return 'Character not allowed "' + h2 + '"';
      }
      if (t2.hasOwnProperty("banned")) {
        var d2 = Array.from(l2).find(function(t3) {
          return r2.includes(t3);
        });
        if (d2) return 'Character not allowed "' + d2 + '"';
      }
      if (t2.hasOwnProperty("lowercase") && true === s2 && r2.toLowerCase() != r2) return "Lowercase only";
      if (t2.hasOwnProperty("uppercase") && true === f2 && r2.toUpperCase() != r2) return "Uppercase only";
      if (t2.hasOwnProperty("whitespace") && false === c2 && /\s/.test(r2)) return "No whitespace";
      if (t2.hasOwnProperty("regex") && true !== e2.test(r2)) return "Failed regex";
      if (t2.hasOwnProperty("trimmed") && true === p2) {
        if (/^\s/.test(r2)) return "Cannot start with whitespace";
        if (/\s$/.test(r2)) return "Cannot end with whitespace";
      }
      return null;
    }], [Number, function(r2, t2) {
      if ("number" != typeof r2) return "Expected Number";
      var e2 = t2.allowNaN, n2 = t2.finite, o2 = t2.min, a2 = t2.max, i2 = t2.even, l2 = t2.odd, s2 = t2.integer;
      if (t2.hasOwnProperty("allowNaN")) {
        if ("boolean" != typeof e2) throw new Error("Invalid AllowNaN Option");
        if (false === e2 && isNaN(r2)) return "NaN not allowed";
      }
      if (t2.hasOwnProperty("finite")) {
        if ("boolean" != typeof n2) throw new Error("Invalid Finite Option");
        if (true === n2 && !isFinite(r2) && !isNaN(r2)) return "Infinity not allowed";
      }
      if (t2.hasOwnProperty("min")) {
        if ("number" != typeof o2 && !isFinite(o2)) throw new Error("Invalid Min Option");
        if (r2 < o2) return "Too small";
      }
      if (t2.hasOwnProperty("max")) {
        if ("number" != typeof a2 || !isFinite(a2)) throw new Error("Invalid Max Option");
        if (r2 > a2) return "Too great";
      }
      if (t2.hasOwnProperty("even")) {
        if ("boolean" != typeof i2) throw new Error("Invalid Even Option");
        if (true === i2 && r2 % 2 != 0) return "Not even";
      }
      if (t2.hasOwnProperty("odd")) {
        if ("boolean" != typeof l2) throw new Error("Invalid Odd Option");
        if (true === l2 && r2 % 2 != 1) return "Not odd";
      }
      if (t2.hasOwnProperty("integer")) {
        if ("boolean" != typeof s2) throw new Error("Invalid Integer Option");
        if (true === s2 && r2 % 1 != 0) return "Not an integer";
      }
      return null;
    }], [Boolean, function(r2, t2) {
      return "boolean" != typeof r2 ? "Expected Boolean" : null;
    }], [null, function(r2, t2) {
      return null !== r2 ? "Expected Null" : null;
    }], [void 0, function(r2, t2) {
      return void 0 !== r2 ? "Expected Undefined" : null;
    }]]);
    function q(r2) {
      var e2 = T.apply(void 0, [].slice.call(arguments, 1)), n2 = e2.format, o2 = e2.options, a2 = e2.ORFormats, i2 = e2.ANDFormats, l2 = e2.NOTFormats;
      if (a2.length > 0 || i2.length > 0 || l2.length > 0) return C(q, r2, e2);
      if (true === o2.nullable && null === r2) return null;
      if (o2.hasOwnProperty("equalTo") && !k(r2, o2.equalTo)) return "Input Not Equal";
      if (n2 === w) ;
      else if (U.has(n2)) {
        R.has(n2) && (o2 = Object.assign({}, R.get(n2), o2));
        var s2 = U.get(n2)(r2, o2);
        if (null !== s2) return s2;
      } else if (Array.isArray(n2) || n2 === Array) {
        var f2 = t(q, r2, n2, o2 = Object.assign({}, R.get(Array), o2));
        if (null !== f2) return f2;
      } else if ("object" == typeof n2 || n2 === Object) {
        if ("object" != typeof r2 || null === r2 || Array.isArray(r2)) return "Expected an Object";
        var u2 = S(q, r2, n2, o2 = Object.assign({}, R.get(Object), o2));
        if (null !== u2) return u2;
      } else {
        if ("function" != typeof n2 && n2 !== Function) throw new Error("Invalid Format");
        var c2 = D(0, r2);
        if (null !== c2) return c2;
        var p2 = S(q, r2, n2, o2);
        if (null !== p2) return p2;
      }
      if (o2.hasOwnProperty("validate")) if (Array.isArray(o2.validate)) for (var h2 = 0; h2 < o2.validate.length; h2++) {
        var d2 = o2.validate[h2](r2);
        if ("string" == typeof d2) {
          if (d2.length < 1) throw new Error("Custom Error Message Must be longer than 0 characters.");
          return d2;
        }
        if ("boolean" != typeof d2) throw new Error("Validation Function Returned Unexpected output");
        if (false === d2) return "Failed Validation Function";
      }
      else {
        var y2 = o2.validate(r2);
        if ("string" == typeof y2) {
          if (y2.length < 1) throw new Error("Custom Error Message Must be longer than 0 characters.");
          return y2;
        }
        if ("boolean" != typeof y2) throw new Error("Validation Function Returned Unexpected output");
        if (false === y2) return "Failed Validation Function";
      }
      return null;
    }
    function V() {
      return q.apply(void 0, [].slice.call(arguments));
    }
    exports.ANY = w, exports.And = function() {
      var r2 = [].slice.call(arguments);
      if (r2.length < 2) throw new Error("Must supply at least 2 formats");
      return r2.forEach(function(r3) {
        return L(r3);
      }), { _: r2[0], _and: r2.slice(1) };
    }, exports.F = E, exports.Format = E, exports.Not = function() {
      var r2 = [].slice.call(arguments);
      if (r2.length < 1) throw new Error("Must supply at least 1 format");
      return r2.forEach(function(r3) {
        return L(r3);
      }), { _: w, _not: r2 };
    }, exports.Or = function() {
      var r2 = [].slice.call(arguments);
      if (r2.length < 2) throw new Error("Must supply at least 2 formats");
      return r2.forEach(function(r3) {
        return L(r3);
      }), { _: r2[0], _or: r2.slice(1) };
    }, exports.allowedOptions = l, exports.customFormat = function r2(t2, e2) {
      if (1 !== arguments.length || "object" != typeof arguments[0] || null === arguments[0]) {
        if ("string" != typeof t2 || t2.length < 1) throw new Error("Custom Format Name Invalid");
        var n2 = L(e2);
        if (null !== n2) throw new Error('Custom Format Invalid, "' + e2 + '"');
        f[t2] = e2;
      } else Object.entries(arguments[0]).forEach(function(t3) {
        r2(t3[0], t3[1]);
      });
    }, exports.details = V, exports.getFormatErrors = function(r2) {
      if (arguments.length < 1) throw new Error("Must supply a format");
      return L(r2);
    }, exports.reconstructFormat = function(r2) {
      var t2 = r2.format, e2 = r2.ANDFormats, n2 = r2.NOTFormats, o2 = r2.ORFormats, a2 = Object.keys(r2.options).length > 0, i2 = Object.keys(o2).length > 0, l2 = Object.keys(e2).length > 0, s2 = Object.keys(n2).length > 0;
      if (a2 || i2 || l2 || s2) {
        var f2 = { _: t2 };
        return a2 && Object.assign(f2, r2.options), i2 && (f2._or = ORFormat), l2 && (f2._and = ANDFormat), s2 && (f2.NOTFormats = NOTFormat), f2;
      }
      return r2.format;
    }, exports.reduceFormat = function() {
      var r2 = [].slice.call(arguments);
      if (!Array.isArray(r2)) throw new Error("Please supply an array of arg(s)");
      if (r2.length > 2) throw new Error("Received too many arguments");
      var t2 = T.apply(void 0, r2), e2 = t2.format;
      return (Object.keys(t2.options).length > 0 || t2.ORFormats.length > 0 || t2.ANDFormats.length > 0 || t2.NOTFormats.length > 0) && (e2 = p({ _: e2 }, t2.options)), t2.ORFormats.length > 0 && (e2._or = t2.ORFormats), t2.ANDFormats.length > 0 && (e2._and = t2.ANDFormats), t2.NOTFormats.length > 0 && (e2._not = t2.NOTFormats), e2;
    }, exports.resolveFormat = T, exports.sandhandsExpress = function() {
      var r2 = arguments;
      return function(t2, e2, n2) {
        if (!t2.hasOwnProperty("body")) return e2.status(500).send("Expected Body");
        var o2 = V.apply(void 0, [t2.body].concat([].slice.call(r2)));
        if (null !== o2) return e2.status(400).json(o2);
        n2();
      };
    }, exports.sanitize = O, exports.setDefault = function(r2, t2) {
      if ((function(r3) {
        return !("object" != typeof r3 || null === r3 || Object.getOwnPropertyNames(r3).length > 0);
      })(r2) && (r2 = Object), Array.isArray(r2) && 0 === r2.length && (r2 = []), !R.has(r2)) throw new Error("Invalid Type");
      var e2 = L(r2 === Object ? {} : r2 === Array ? [] : r2);
      if (null !== e2) throw new Error('Invalid Default Options, Error: "' + e2 + '"');
      R.set(r2, Object.assign({}, R.get(r2), t2));
    }, exports.valid = m;
  }
});

// source/input/canonical.js
var DIGITAL_INPUTS = Object.freeze([
  "a",
  "b",
  "x",
  "y",
  "lb",
  "rb",
  "back",
  "start",
  "guide",
  "ls",
  "rs",
  "dpadUp",
  "dpadDown",
  "dpadLeft",
  "dpadRight",
  "paddle1",
  "paddle2",
  "paddle3",
  "paddle4",
  "touchpad",
  "misc1",
  "misc2",
  "misc3",
  "misc4"
]);
var TRIGGER_INPUTS = Object.freeze(["lt", "rt"]);
var STICK_AXIS_INPUTS = Object.freeze(["leftStickX", "leftStickY", "rightStickX", "rightStickY"]);
var ANALOG_INPUTS = Object.freeze([...TRIGGER_INPUTS, ...STICK_AXIS_INPUTS]);
var ALL_CANONICAL_INPUTS = Object.freeze([...DIGITAL_INPUTS, ...ANALOG_INPUTS]);
var digitalSet = new Set(DIGITAL_INPUTS);
var triggerSet = new Set(TRIGGER_INPUTS);
var stickAxisSet = new Set(STICK_AXIS_INPUTS);
var canonicalSet = new Set(ALL_CANONICAL_INPUTS);
var isDigitalInput = (name) => digitalSet.has(name);
var isTriggerInput = (name) => triggerSet.has(name);
var isStickAxisInput = (name) => stickAxisSet.has(name);
var isCanonicalInput = (name) => canonicalSet.has(name);
function inputKind(name) {
  if (digitalSet.has(name)) return "digital";
  if (triggerSet.has(name)) return "trigger";
  if (stickAxisSet.has(name)) return "stickAxis";
  return null;
}
var button = (index) => Object.freeze({ type: "button", index });
var analogButton = (index) => Object.freeze({ type: "button", index, analog: true });
var axis = (index) => Object.freeze({ type: "axis", index });
var STANDARD_MAPPING = Object.freeze({
  a: button(0),
  b: button(1),
  x: button(2),
  y: button(3),
  lb: button(4),
  rb: button(5),
  lt: analogButton(6),
  rt: analogButton(7),
  back: button(8),
  start: button(9),
  ls: button(10),
  rs: button(11),
  dpadUp: button(12),
  dpadDown: button(13),
  dpadLeft: button(14),
  dpadRight: button(15),
  guide: button(16),
  leftStickX: axis(0),
  leftStickY: axis(1),
  rightStickX: axis(2),
  rightStickY: axis(3)
});
var STICK_INPUTS = Object.freeze(["leftStick", "rightStick"]);
var ACTION_STICK_ALIASES = Object.freeze({
  leftStick: { x: "leftStickX", y: "leftStickY" },
  rightStick: { x: "rightStickX", y: "rightStickY" }
});

// source/input/bindings.js
var import_sandhands = __toESM(require_Sandhands(), 1);
var BINDING_TYPES = /* @__PURE__ */ new Set(["button", "axis", "hat", "legacyHatAxis"]);
var BINDING_FORMAT = {
  type: String,
  index: Number,
  sign: Number,
  invert: Boolean,
  threshold: Number,
  analog: Boolean,
  mode: String,
  min: Number,
  max: Number
};
function bindingError(binding) {
  if (binding === null || binding === void 0) return null;
  if (typeof binding !== "object" || Array.isArray(binding)) return "Binding must be an object or null";
  if (!(0, import_sandhands.valid)(binding, BINDING_FORMAT, { strict: false, allOptional: true }))
    return "Binding has invalid field types";
  if (!BINDING_TYPES.has(binding.type)) return `Unknown binding type: ${String(binding.type)}`;
  if (!Number.isInteger(binding.index) || binding.index < 0) return "Binding index must be a non-negative integer";
  if (binding.sign !== void 0 && binding.sign !== 1 && binding.sign !== -1) return "Binding sign must be 1 or -1";
  if (binding.threshold !== void 0 && (!Number.isFinite(binding.threshold) || binding.threshold < 0 || binding.threshold > 1))
    return "Binding threshold must be a number between 0 and 1";
  if (binding.min !== void 0 && !Number.isFinite(binding.min)) return "Binding min must be finite";
  if (binding.max !== void 0 && !Number.isFinite(binding.max)) return "Binding max must be finite";
  if (binding.min !== void 0 && binding.max !== void 0 && binding.min === binding.max)
    return "Binding min and max must differ";
  if (binding.direction !== void 0 && typeof binding.direction !== "string" && typeof binding.direction !== "number")
    return "Binding direction must be a string or number";
  return null;
}
function isBinding(binding) {
  return typeof binding === "object" && binding !== null && bindingError(binding) === null;
}
function normalizeBinding(binding, targetInput) {
  if (binding === null || binding === void 0) return null;
  const error = bindingError(binding);
  if (error) throw new Error(error);
  const kind = inputKind(targetInput);
  const result = { type: binding.type, index: binding.index };
  if (binding.type === "button") {
    if (kind === "trigger" || kind === "stickAxis") result.analog = true;
    return result;
  }
  if (binding.type === "axis") {
    if (kind === "digital") {
      result.sign = binding.sign === -1 ? -1 : 1;
      result.threshold = binding.threshold ?? 0.5;
      if (binding.invert) result.invert = true;
      return result;
    }
    if (binding.analog) result.analog = true;
    if (binding.mode) result.mode = binding.mode;
    if (binding.invert || binding.sign === -1) result.invert = true;
    if (kind === "trigger") result.mode = "trigger";
    if (binding.min !== void 0) result.min = binding.min;
    if (binding.max !== void 0) result.max = binding.max;
    return result;
  }
  if (binding.type === "legacyHatAxis") {
    result.direction = binding.direction;
    return result;
  }
  result.direction = binding.direction;
  return result;
}
function bindingsConflict(a, b) {
  if (!a || !b) return false;
  if (a.type !== b.type) return false;
  if (a.type === "hat" || a.type === "legacyHatAxis") {
    if (a.index !== b.index) return false;
    if (a.direction === void 0 || b.direction === void 0) return true;
    return String(a.direction) === String(b.direction);
  }
  if (a.type === "button") return a.index === b.index;
  if (a.type === "axis") {
    if (a.index !== b.index) return false;
    if (a.sign === void 0 || b.sign === void 0) return true;
    return a.sign === b.sign;
  }
  return false;
}
function cloneBinding(binding) {
  return binding ? { ...binding } : binding;
}

// source/input/evaluate.js
var clamp = (value, min, max) => value < min ? min : value > max ? max : value;
function readRawButton(raw, index) {
  const button3 = raw?.buttons?.[index];
  if (!button3) return { pressed: false, value: 0 };
  return {
    pressed: !!button3.pressed,
    value: Number.isFinite(button3.value) ? button3.value : button3.pressed ? 1 : 0
  };
}
function readRawAxis(raw, index) {
  const value = raw?.axes?.[index];
  return Number.isFinite(value) ? value : 0;
}
function decodeLegacyHatAxis(rawValue) {
  let x, y;
  if (rawValue >= 1.01) return { x: 0, y: 0 };
  if (rawValue <= -0.99 || Math.abs(rawValue) <= 0.15) x = 0;
  else if (rawValue > 0) x = -1;
  else x = 1;
  if (rawValue > 1.01 || Math.abs(Math.abs(rawValue) - 0.7) <= 0.1 || Math.abs(rawValue + 0.4) <= 0.1) y = 0;
  else if (Math.abs(rawValue) > 0.5) y = -1;
  else y = 1;
  return { x, y };
}
function evalDigital(binding, raw) {
  if (!binding) return false;
  switch (binding.type) {
    case "button":
      return readRawButton(raw, binding.index).pressed;
    case "axis": {
      let value = readRawAxis(raw, binding.index);
      if (binding.invert) value = -value;
      const threshold = binding.threshold ?? 0.5;
      if (binding.sign === 1) return value >= threshold;
      if (binding.sign === -1) return value <= -threshold;
      return Math.abs(value) >= threshold;
    }
    case "legacyHatAxis": {
      const value = readRawAxis(raw, binding.index);
      const point = decodeLegacyHatAxis(value);
      if (binding.direction === "left") return point.x === -1;
      if (binding.direction === "right") return point.x === 1;
      if (binding.direction === "up") return point.y === -1;
      if (binding.direction === "down") return point.y === 1;
      return false;
    }
    case "hat":
      return false;
    default:
      return false;
  }
}
function evalAnalog(binding, raw, kind) {
  if (!binding) return 0;
  if (binding.type === "button") {
    const button3 = readRawButton(raw, binding.index);
    if (kind === "trigger") return clamp(button3.value, 0, 1);
    return clamp(button3.value, 0, 1);
  }
  if (binding.type !== "axis") return 0;
  let value = readRawAxis(raw, binding.index);
  if (binding.invert) value = -value;
  if (kind === "trigger") {
    if (binding.min !== void 0 && binding.max !== void 0) {
      const span = binding.max - binding.min;
      return clamp((value - binding.min) / span, 0, 1);
    }
    return clamp((value + 1) / 2, 0, 1);
  }
  if (binding.min !== void 0 && binding.max !== void 0) {
    const min = Math.min(binding.min, binding.max);
    const max = Math.max(binding.min, binding.max);
    const center = (min + max) / 2;
    const half = (max - min) / 2;
    return half === 0 ? 0 : clamp((value - center) / half, -1, 1);
  }
  return clamp(value, -1, 1);
}
function evaluateInput(name, mapping, raw) {
  if (!mapping) {
    return inputKind(name) === "digital" ? false : 0;
  }
  const binding = mapping[name];
  const kind = inputKind(name);
  if (kind === "digital") return evalDigital(binding, raw);
  if (kind === "trigger") return evalAnalog(binding, raw, "trigger");
  if (kind === "stickAxis") return evalAnalog(binding, raw, "stickAxis");
  return void 0;
}
function applyRadialDeadzone(x, y, deadzone) {
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : 0, 0, 0.99);
  const magnitude = Math.hypot(x, y);
  if (magnitude <= dz) return { x: 0, y: 0 };
  const scaled = clamp((magnitude - dz) / (1 - dz), 0, 1);
  const ratio = scaled / magnitude;
  return { x: clamp(x * ratio, -1, 1), y: clamp(y * ratio, -1, 1) };
}
function getStick(mapping, raw, side, deadzone) {
  const x = evalAnalog(mapping?.[`${side}StickX`], raw, "stickAxis");
  const y = evalAnalog(mapping?.[`${side}StickY`], raw, "stickAxis");
  return applyRadialDeadzone(x, y, deadzone);
}
function getDPad(mapping, raw) {
  const left = evalDigital(mapping?.dpadLeft, raw);
  const right = evalDigital(mapping?.dpadRight, raw);
  const up = evalDigital(mapping?.dpadUp, raw);
  const down = evalDigital(mapping?.dpadDown, raw);
  return { x: (right ? 1 : 0) - (left ? 1 : 0), y: (down ? 1 : 0) - (up ? 1 : 0) };
}

// source/sdl/parser.js
var SDL_TO_CANONICAL = Object.freeze({
  a: "a",
  b: "b",
  x: "x",
  y: "y",
  leftshoulder: "lb",
  rightshoulder: "rb",
  lefttrigger: "lt",
  righttrigger: "rt",
  back: "back",
  start: "start",
  guide: "guide",
  leftstick: "ls",
  rightstick: "rs",
  dpup: "dpadUp",
  dpdown: "dpadDown",
  dpleft: "dpadLeft",
  dpright: "dpadRight",
  leftx: "leftStickX",
  lefty: "leftStickY",
  rightx: "rightStickX",
  righty: "rightStickY",
  paddle1: "paddle1",
  paddle2: "paddle2",
  paddle3: "paddle3",
  paddle4: "paddle4",
  touchpad: "touchpad",
  misc1: "misc1",
  misc2: "misc2",
  misc3: "misc3",
  misc4: "misc4"
});
var TOKEN_PATTERN = /^([+-]?)([abhm])(\d+)(?:\.(\d+))?(~?)$/;
function parseSDLToken(token) {
  if (typeof token !== "string") return { error: "Token must be a string" };
  const match = TOKEN_PATTERN.exec(token.trim());
  if (!match) return { error: `Unsupported SDL token: ${token}` };
  const [, sign, kind, rawIndex, rawHatDirection, inverted] = match;
  const index = Number(rawIndex);
  if (kind === "b") return { binding: { type: "button", index } };
  if (kind === "a") {
    if (sign === "+" || sign === "-")
      return { binding: { type: "axis", index, sign: sign === "+" ? 1 : -1, threshold: 0.5 } };
    const binding = { type: "axis", index };
    if (inverted === "~") binding.invert = true;
    return { binding };
  }
  if (kind === "h") {
    return {
      binding: { type: "hat", index, direction: rawHatDirection === void 0 ? 0 : Number(rawHatDirection) },
      unsupported: "Hats are not exposed by the browser Gamepad API"
    };
  }
  return { error: `Unsupported SDL token kind: ${token}` };
}
function parseMappingString(mapString, options = {}) {
  const mapping = {};
  const unresolved = [];
  const unsupportedKeys = [];
  if (typeof mapString !== "string" || mapString.length === 0) return { mapping, unresolved, unsupportedKeys };
  const pieces = mapString.split(",");
  for (const piece of pieces) {
    if (!piece) continue;
    const separator = piece.indexOf(":");
    if (separator < 0) continue;
    const sdlKey = piece.slice(0, separator);
    const token = piece.slice(separator + 1);
    if (sdlKey === "platform") continue;
    const canonicalName = options.canonical === false ? sdlKey : SDL_TO_CANONICAL[sdlKey];
    if (!canonicalName) {
      unsupportedKeys.push(sdlKey);
      continue;
    }
    const parsed = parseSDLToken(token);
    if (parsed.error || !parsed.binding) {
      unsupportedKeys.push(`${sdlKey}:${token}`);
      continue;
    }
    const binding = { ...parsed.binding };
    if ((canonicalName === "lt" || canonicalName === "rt") && binding.type === "axis") binding.mode = "trigger";
    mapping[canonicalName] = binding;
    if (parsed.unsupported) {
      unresolved.push({ input: canonicalName, token, reason: parsed.unsupported });
    }
  }
  return { mapping, unresolved, unsupportedKeys };
}
function parseGameControllerDB(text) {
  if (typeof text !== "string") throw new Error("GameControllerDB data must be a string");
  const entries = [];
  const lines = text.split(/\r?\n/);
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
    const rawLine = lines[lineNumber].trim();
    if (!rawLine || rawLine.startsWith("#")) continue;
    const fields = rawLine.split(",");
    if (fields.length < 2) continue;
    const guid = fields[0].trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(guid)) continue;
    const name = fields[1].trim();
    let platform = "";
    const tokens = {};
    const mapParts = [];
    for (let i = 2; i < fields.length; i++) {
      const field = fields[i].trim();
      if (!field) continue;
      const separator = field.indexOf(":");
      if (separator < 0) continue;
      const key = field.slice(0, separator);
      const value = field.slice(separator + 1);
      if (key === "platform") {
        platform = value;
        continue;
      }
      if (key === "crc" || key === "type") continue;
      tokens[key] = value;
      mapParts.push(field);
    }
    entries.push({ guid, name, platform, tokens, mapString: mapParts.join(",") });
  }
  return entries;
}
function compactEntries(entries, meta = {}) {
  const platforms = [];
  const platformIndex = /* @__PURE__ */ new Map();
  const names = [];
  const nameIndex = /* @__PURE__ */ new Map();
  const maps = [];
  const mapIndex = /* @__PURE__ */ new Map();
  const rows = [];
  for (const entry of entries) {
    if (!platformIndex.has(entry.platform)) {
      platformIndex.set(entry.platform, platforms.length);
      platforms.push(entry.platform);
    }
    if (!nameIndex.has(entry.name)) {
      nameIndex.set(entry.name, names.length);
      names.push(entry.name);
    }
    if (!mapIndex.has(entry.mapString)) {
      mapIndex.set(entry.mapString, maps.length);
      maps.push(entry.mapString);
    }
    rows.push([
      entry.guid,
      nameIndex.get(entry.name),
      platformIndex.get(entry.platform),
      mapIndex.get(entry.mapString)
    ]);
  }
  return {
    meta: {
      rows: rows.length,
      uniqueMappings: maps.length,
      ...meta
    },
    platforms,
    names,
    maps,
    rows
  };
}
function generateCompactDatabase(text, meta = {}) {
  return compactEntries(parseGameControllerDB(text), {
    source: "https://github.com/mdqinc/SDL_GameControllerDB",
    format: "SDL 2.0.16",
    license: "zlib",
    ...meta
  });
}

// source/sdl/database.js
var validatedCompactDatabases = /* @__PURE__ */ new WeakSet();
var GUID_PATTERN = /^[0-9a-f]{32}$/;
function normalizeTokenMap(tokens, label) {
  if (typeof tokens !== "object" || tokens === null || Array.isArray(tokens))
    throw new Error(`${label} tokens must be an object of SDL token strings`);
  const parts = [];
  for (const [key, value] of Object.entries(tokens)) {
    if (key === "platform" || key === "crc" || key === "type") continue;
    if (typeof value !== "string")
      throw new Error(`${label} token "${key}" must be an SDL token string`);
    parts.push(`${key}:${value}`);
  }
  return parts.join(",");
}
function normalizeEntry(entry, index) {
  const label = `Controller entry ${index}`;
  if (typeof entry !== "object" || entry === null || Array.isArray(entry))
    throw new Error(`${label} must be an object`);
  const guid = String(entry.guid ?? "").toLowerCase();
  if (!GUID_PATTERN.test(guid)) throw new Error(`${label} has an invalid GUID (expected 32 hex characters)`);
  if (typeof entry.name !== "string" || entry.name.length === 0)
    throw new Error(`${label} must have a non-empty name`);
  let mapString = "";
  if (typeof entry.mapString === "string") {
    mapString = entry.mapString;
  } else if (typeof entry.mapping === "string") {
    mapString = entry.mapping;
  } else if (entry.mapping !== void 0) {
    if (typeof entry.mapping !== "object" || entry.mapping === null || Array.isArray(entry.mapping))
      throw new Error(`${label} mapping must be an SDL mapping string or token object`);
    mapString = normalizeTokenMap(entry.mapping, label);
  } else if (entry.tokens !== void 0) {
    mapString = normalizeTokenMap(entry.tokens, label);
  } else if (typeof entry.mapString !== "string" && typeof entry.mapping !== "string") {
    throw new Error(`${label} must define mapString, mapping, or tokens`);
  }
  return {
    guid,
    name: entry.name,
    platform: typeof entry.platform === "string" ? entry.platform : "",
    mapString
  };
}
function validateCompactDatabase(database) {
  if (validatedCompactDatabases.has(database)) return database;
  for (const key of ["platforms", "names", "maps", "rows"]) {
    if (!Array.isArray(database[key]))
      throw new Error(`Compact controller database must contain a "${key}" array`);
  }
  if (!database.platforms.every((value) => typeof value === "string"))
    throw new Error("Compact controller database platforms must be strings");
  if (!database.names.every((value) => typeof value === "string"))
    throw new Error("Compact controller database names must be strings");
  if (!database.maps.every((value) => typeof value === "string"))
    throw new Error("Compact controller database maps must be strings");
  for (let index = 0; index < database.rows.length; index++) {
    const row = database.rows[index];
    const label = `Compact controller database row ${index}`;
    if (!Array.isArray(row) || row.length !== 4)
      throw new Error(`${label} must be a [guid, nameIndex, platformIndex, mapIndex] tuple`);
    if (!GUID_PATTERN.test(String(row[0]).toLowerCase())) throw new Error(`${label} has an invalid GUID`);
    if (!Number.isInteger(row[1]) || row[1] < 0 || row[1] >= database.names.length)
      throw new Error(`${label} has an invalid name index`);
    if (!Number.isInteger(row[2]) || row[2] < 0 || row[2] >= database.platforms.length)
      throw new Error(`${label} has an invalid platform index`);
    if (!Number.isInteger(row[3]) || row[3] < 0 || row[3] >= database.maps.length)
      throw new Error(`${label} has an invalid mapping index`);
  }
  if (database.meta !== void 0 && (typeof database.meta !== "object" || database.meta === null || Array.isArray(database.meta)))
    throw new Error("Compact controller database meta must be an object");
  validatedCompactDatabases.add(database);
  return database;
}
function normalizeDatabase(input) {
  if (input === null || input === void 0) return null;
  let value = input;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) throw new Error("Controller database input is empty");
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        value = JSON.parse(trimmed);
      } catch (error) {
        throw new Error(`Invalid controller database JSON: ${error.message}`);
      }
    } else {
      const entries = parseGameControllerDB(value);
      if (entries.length === 0)
        throw new Error("No valid controller mappings found in GameControllerDB text");
      return compactEntries(entries, { source: "custom" });
    }
  }
  if (Array.isArray(value)) {
    const entries = value.map(normalizeEntry);
    return compactEntries(entries, { source: "custom" });
  }
  if (typeof value === "object" && value !== null) {
    if (Array.isArray(value.rows) && Array.isArray(value.maps) && Array.isArray(value.names))
      return validateCompactDatabase(value);
    if (Array.isArray(value.entries)) return normalizeDatabase(value.entries);
    if (Object.prototype.hasOwnProperty.call(value, "database")) return normalizeDatabase(value.database);
    if (typeof value.type === "string" && value.match !== void 0)
      throw new Error(
        "Controller database input looks like a controller definition; pass definitions with the definitions option or parseControllerDefinitions instead"
      );
  }
  throw new Error(
    "Unsupported controller database format. Expected GameControllerDB text, compact JSON ({ platforms, names, maps, rows }), or an entries array."
  );
}
function parseMappingDatabase(input) {
  return normalizeDatabase(input);
}
function serializeMappingDatabase(input, space = 0) {
  const database = normalizeDatabase(input);
  return JSON.stringify(database, null, space > 0 ? space : void 0);
}

// source/sdl/matcher.js
var databaseIndexes = /* @__PURE__ */ new WeakMap();
function detectPlatform(navigatorImpl) {
  const candidates = [
    navigatorImpl?.userAgentData?.platform,
    navigatorImpl?.platform,
    navigatorImpl?.userAgent
  ].filter((value) => typeof value === "string").join(" ");
  if (!candidates) return "";
  if (/iphone|ipad|ipod|ios/i.test(candidates)) return "iOS";
  if (/android/i.test(candidates)) return "Android";
  if (/mac\s*os|macos|macintosh|macintel|macppc|mac68k|\bmac\b/i.test(candidates)) return "Mac OS X";
  if (/win/i.test(candidates)) return "Windows";
  if (/linux|x11|cros/i.test(candidates)) return "Linux";
  return "";
}
function normalizeControllerName(name) {
  return String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}
function parseGamepadId(id) {
  const rawId = String(id ?? "");
  let vendor = null;
  let product = null;
  const patterns = [
    /Vendor:\s*(?:0x)?([0-9a-f]{4})\s+Product:\s*(?:0x)?([0-9a-f]{4})/i,
    /vendor[=:]\s*(?:0x)?([0-9a-f]{4}).*?product[=:]\s*(?:0x)?([0-9a-f]{4})/i,
    /^([0-9a-f]{4})-([0-9a-f]{4})-/i
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(rawId);
    if (match) {
      vendor = match[1].toLowerCase();
      product = match[2].toLowerCase();
      break;
    }
  }
  let name = rawId;
  name = name.replace(/\([^)]*(?:vendor:|product:|standard gamepad|xinput)[^)]*\)/gi, " ");
  name = name.replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, "");
  name = name.replace(/\s+/g, " ").trim();
  const normalizedName = normalizeControllerName(name);
  return { rawId, name, normalizedName, vendor, product };
}
function createFingerprint(fingerprint, platform = "") {
  const platformKey = platform || "any";
  if (fingerprint.vendor && fingerprint.product)
    return `vp:${fingerprint.vendor}:${fingerprint.product}:${platformKey}`;
  return `name:${fingerprint.normalizedName || "unknown"}:${platformKey}`;
}
function guidVendorProduct(guid) {
  if (typeof guid !== "string" || guid.length < 20) return null;
  const vendor = guid.slice(10, 12) + guid.slice(8, 10);
  const product = guid.slice(18, 20) + guid.slice(16, 18);
  return { vendor: vendor.toLowerCase(), product: product.toLowerCase() };
}
function getDatabaseIndex(database) {
  if (!database) return null;
  const canCache = typeof database === "object";
  if (canCache && databaseIndexes.has(database)) return databaseIndexes.get(database);
  const normalized = normalizeDatabase(database);
  if (!normalized) return null;
  const { rows: compactRows, names, maps, platforms } = normalized;
  const rows = compactRows.map((row) => ({
    guid: row[0],
    name: names[row[1]] ?? "",
    platform: platforms[row[2]] ?? "",
    mapString: maps[row[3]] ?? ""
  }));
  const index = {
    rows,
    byGuid: /* @__PURE__ */ new Map(),
    byVendorProduct: /* @__PURE__ */ new Map(),
    byName: /* @__PURE__ */ new Map(),
    parsedMaps: /* @__PURE__ */ new Map()
  };
  for (const row of rows) {
    if (!index.byGuid.has(row.guid)) index.byGuid.set(row.guid, []);
    index.byGuid.get(row.guid).push(row);
    const vendorProduct = guidVendorProduct(row.guid);
    if (vendorProduct) {
      const key = `${vendorProduct.vendor}:${vendorProduct.product}`;
      if (!index.byVendorProduct.has(key)) index.byVendorProduct.set(key, []);
      index.byVendorProduct.get(key).push(row);
    }
    const nameKey = normalizeControllerName(row.name);
    if (nameKey) {
      if (!index.byName.has(nameKey)) index.byName.set(nameKey, []);
      index.byName.get(nameKey).push(row);
    }
  }
  if (canCache) databaseIndexes.set(database, index);
  return index;
}
function pickRow(candidates, platform, fingerprint) {
  if (!candidates || candidates.length === 0) return null;
  const platformMatches = platform ? candidates.filter((row) => row.platform === platform) : [];
  const pool = platformMatches.length > 0 ? platformMatches : candidates;
  const nameMatches = fingerprint.normalizedName ? pool.filter((row) => normalizeControllerName(row.name) === fingerprint.normalizedName) : [];
  return (nameMatches.length > 0 ? nameMatches : pool)[0] ?? null;
}
function parseRowMapping(index, row) {
  if (index.parsedMaps.has(row.mapString)) return index.parsedMaps.get(row.mapString);
  const parsed = parseMappingString(row.mapString);
  index.parsedMaps.set(row.mapString, parsed);
  return parsed;
}
function resolveSdlMapping(database, fingerprint, platform = "") {
  const index = getDatabaseIndex(database);
  if (!index) return null;
  let row = null;
  let source = null;
  if (fingerprint.vendor && fingerprint.product) {
    const key = `${fingerprint.vendor}:${fingerprint.product}`;
    row = pickRow(index.byVendorProduct.get(key), platform, fingerprint);
    if (row) source = "sdl-guid";
  }
  if (!row && fingerprint.normalizedName) {
    row = pickRow(index.byName.get(fingerprint.normalizedName), platform, fingerprint);
    if (row) source = "sdl-name";
  }
  if (!row) return null;
  const parsed = parseRowMapping(index, row);
  if (!parsed.mapping || Object.keys(parsed.mapping).length === 0) return null;
  return {
    mapping: parsed.mapping,
    unresolved: parsed.unresolved,
    unsupportedKeys: parsed.unsupportedKeys,
    type: row.name,
    source,
    details: {
      name: row.name,
      guid: row.guid,
      platform: row.platform
    }
  };
}

// source/controllers/definitions.js
function validateDefinition(definition, index = 0) {
  const label = index === null ? "Controller definition" : `Controller definition ${index}`;
  if (typeof definition !== "object" || definition === null || Array.isArray(definition))
    throw new Error(`${label} must be an object`);
  if (typeof definition.type !== "string" || definition.type.length === 0)
    throw new Error(`${label} type must be a non-empty string`);
  if (definition.match instanceof RegExp) {
  } else if (typeof definition.match === "string") {
    if (definition.match.length === 0) throw new Error(`${label} match must not be empty`);
  } else {
    throw new Error(`${label} match must be a string or RegExp`);
  }
  if (definition.mapping !== void 0) {
    if (typeof definition.mapping !== "object" || definition.mapping === null || Array.isArray(definition.mapping))
      throw new Error(`${label} mapping must be an object`);
    for (const [input, binding] of Object.entries(definition.mapping)) {
      if (!isCanonicalInput(input))
        throw new Error(`${label} mapping contains unknown canonical input "${input}"`);
      const error = bindingError(binding);
      if (error) throw new Error(`${label} mapping "${input}" is invalid: ${error}`);
    }
  }
  if (definition.extraButtons !== void 0) {
    if (typeof definition.extraButtons !== "object" || definition.extraButtons === null || Array.isArray(definition.extraButtons))
      throw new Error(`${label} extraButtons must be an object`);
    for (const [name, index2] of Object.entries(definition.extraButtons)) {
      if (!Number.isInteger(index2) || index2 < 0)
        throw new Error(`${label} extraButtons "${name}" must map to a non-negative integer index`);
    }
  }
  if (definition.details !== void 0 && (typeof definition.details !== "object" || definition.details === null || Array.isArray(definition.details)))
    throw new Error(`${label} details must be an object`);
  if (definition.features !== void 0 && typeof definition.features !== "function")
    throw new Error(`${label} features must be a function`);
  if (definition.unresolved !== void 0 && !Array.isArray(definition.unresolved))
    throw new Error(`${label} unresolved must be an array`);
  return definition;
}
function parseControllerDefinitions(input) {
  if (input === null || input === void 0) return [];
  let value = input;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) throw new Error("Definitions must be an array, a single definition, or JSON");
    if (!trimmed.startsWith("{") && !trimmed.startsWith("["))
      throw new Error("Definitions must be an array, a single definition, or an object with a definitions/controllers array");
    try {
      value = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(`Invalid controller definitions JSON: ${error.message}`);
    }
  }
  if (Array.isArray(value)) return value.map((definition, index) => validateDefinition(definition, index));
  if (typeof value === "object") {
    if (Array.isArray(value.definitions)) return parseControllerDefinitions(value.definitions);
    if (Array.isArray(value.controllers)) return parseControllerDefinitions(value.controllers);
    if (Object.prototype.hasOwnProperty.call(value, "type") || Object.prototype.hasOwnProperty.call(value, "match"))
      return [validateDefinition(value, null)];
  }
  throw new Error(
    "Definitions must be an array, a single definition, or an object with a definitions/controllers array"
  );
}

// source/input/resolve.js
function matchesDefinition(definition, id) {
  if (!definition || typeof definition !== "object") return false;
  const { match } = definition;
  if (typeof match === "string") return match.length > 0 && String(id).includes(match);
  if (match instanceof RegExp) {
    match.lastIndex = 0;
    return match.test(String(id));
  }
  return false;
}
function resolveControllerDescriptor({
  gamepad,
  database = null,
  definitions = [],
  platform = "",
  navigatorImpl = null,
  standardMapping = true
}) {
  const fingerprint = parseGamepadId(gamepad.id);
  const detectedPlatform = platform || detectPlatform(navigatorImpl);
  const fingerprintKey = createFingerprint(fingerprint, detectedPlatform);
  const allDefinitions = [...definitions];
  const builtin = allDefinitions.find((definition) => matchesDefinition(definition, gamepad.id)) || null;
  const common = {
    fingerprint,
    fingerprintKey,
    platform: detectedPlatform,
    features: builtin?.features ?? null,
    extraButtons: builtin?.extraButtons ?? null
  };
  if (standardMapping && gamepad.mapping === "standard") {
    return {
      ...common,
      mapping: STANDARD_MAPPING,
      source: "standard",
      type: builtin?.type ?? "standard gamepad",
      details: { name: fingerprint.name, ...builtin?.details ?? {} },
      unresolved: [],
      unsupportedKeys: []
    };
  }
  const sdl = resolveSdlMapping(database, fingerprint, detectedPlatform);
  if (sdl) {
    const mapping = { ...sdl.mapping };
    let unresolved = [...sdl.unresolved];
    if (builtin?.mapping) {
      const unresolvedNames = new Set(unresolved.map((item) => item.input));
      for (const [name, binding] of Object.entries(builtin.mapping)) {
        if (!(name in mapping) || unresolvedNames.has(name)) {
          mapping[name] = binding;
          unresolved = unresolved.filter((item) => item.input !== name);
        }
      }
    }
    return {
      ...common,
      mapping,
      source: sdl.source,
      type: builtin?.type ?? sdl.type,
      details: { ...sdl.details, ...builtin?.details ?? {} },
      unresolved,
      unsupportedKeys: sdl.unsupportedKeys
    };
  }
  if (builtin && builtin.mapping) {
    return {
      ...common,
      mapping: builtin.mapping,
      source: "builtin",
      type: builtin.type,
      details: builtin.details ? { name: fingerprint.name, ...builtin.details } : { name: fingerprint.name },
      unresolved: builtin.unresolved ?? [],
      unsupportedKeys: []
    };
  }
  return {
    ...common,
    mapping: {},
    source: "fallback",
    type: "unknown",
    details: { name: fingerprint.name },
    unresolved: [],
    unsupportedKeys: []
  };
}
function normalizeDefinitions(definitions) {
  return parseControllerDefinitions(definitions);
}

// source/pad/snapshot.js
function toSnapshot(gamepad, fallbackIndex = 0) {
  const buttons = Array.from(gamepad?.buttons ?? [], (button3) => ({
    pressed: !!button3?.pressed,
    value: Number.isFinite(button3?.value) ? button3.value : button3?.pressed ? 1 : 0
  }));
  const axes = Array.from(gamepad?.axes ?? [], (value) => Number.isFinite(value) ? value : 0);
  return {
    index: Number.isInteger(gamepad?.index) ? gamepad.index : fallbackIndex,
    id: String(gamepad?.id ?? ""),
    mapping: String(gamepad?.mapping ?? ""),
    connected: gamepad?.connected !== false,
    buttons,
    axes,
    timestamp: Number.isFinite(gamepad?.timestamp) ? gamepad.timestamp : 0,
    vibrationActuator: gamepad?.vibrationActuator ?? gamepad?.hapticActuators?.[0] ?? null
  };
}
function readGamepads(navigatorImpl) {
  const rawList = navigatorImpl.getGamepads();
  const list = Array.from(rawList ?? []);
  const snapshots = [];
  for (let i = 0; i < list.length; i++) {
    const gamepad = list[i];
    if (!gamepad) continue;
    snapshots.push(toSnapshot(gamepad, i));
  }
  return snapshots;
}

// source/pad/internal.js
var controllerInternals = /* @__PURE__ */ new WeakMap();
function setControllerInternal(controller, internal) {
  controllerInternals.set(controller, internal);
}
function getControllerInternal(controller) {
  return controllerInternals.get(controller) ?? null;
}

// source/utils.js
function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual(a[key], b[key])) return false;
  }
  return true;
}
function abortError(message = "The operation was aborted") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

// source/pad/createPad.js
function createCache() {
  return {
    mapping: null,
    buttons: /* @__PURE__ */ new Map(),
    triggers: /* @__PURE__ */ new Map(),
    sticks: /* @__PURE__ */ new Map(),
    dPad: null,
    dPadReady: false,
    justPressed: /* @__PURE__ */ new Map(),
    justReleased: /* @__PURE__ */ new Map()
  };
}
function createControllerProxy(state, context) {
  const { sample, isDestroyed } = context;
  const views = {};
  const ensureFresh = () => {
    if (!isDestroyed()) sample(false);
    return state;
  };
  const getMapping = () => {
    if (state.cache.mapping) return state.cache.mapping;
    const mapping = { ...state.baseMapping };
    for (const [name, binding] of Object.entries(state.overrides)) {
      if (binding === null) delete mapping[name];
      else mapping[name] = binding;
    }
    state.cache.mapping = mapping;
    return mapping;
  };
  const getUnresolved = () => {
    if (!state.descriptor.unresolved || state.descriptor.unresolved.length === 0) return [];
    const mapping = getMapping();
    return state.descriptor.unresolved.filter((item) => {
      if (Object.prototype.hasOwnProperty.call(state.overrides, item.input)) return false;
      const binding = mapping[item.input];
      return !binding || binding.type === "hat";
    });
  };
  const cloneMapping = (mapping) => {
    const copy = {};
    for (const [name, binding] of Object.entries(mapping ?? {})) copy[name] = cloneBinding(binding);
    return copy;
  };
  const readButton = (property) => {
    ensureFresh();
    if (isDigitalInput(property)) {
      if (!state.cache.buttons.has(property))
        state.cache.buttons.set(property, evalDigital(getMapping()[property], state.currentRaw));
      return state.cache.buttons.get(property);
    }
    const extra = state.descriptor.extraButtons;
    if (extra && Object.prototype.hasOwnProperty.call(extra, property)) {
      if (!state.cache.buttons.has(property)) {
        const index = extra[property];
        state.cache.buttons.set(property, readRawButton(state.currentRaw, index).pressed);
      }
      return state.cache.buttons.get(property);
    }
    return void 0;
  };
  const getButtonsView = () => {
    if (views.buttons) return views.buttons;
    const extra = state.descriptor.extraButtons;
    const keys = [...DIGITAL_INPUTS, ...extra ? Object.keys(extra) : []];
    const target2 = {};
    for (const key of keys) {
      Object.defineProperty(target2, key, {
        enumerable: true,
        configurable: true,
        get() {
          return readButton(key);
        }
      });
    }
    views.buttons = new Proxy(target2, {
      get(proxyTarget, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        if (property === "toJSON")
          return () => Object.fromEntries(keys.map((key) => [key, readButton(key)]));
        return readButton(property);
      },
      has(proxyTarget, property) {
        if (property === "toJSON") return true;
        if (isDigitalInput(property)) return true;
        return !!extra && Object.prototype.hasOwnProperty.call(extra, property);
      },
      ownKeys() {
        return keys;
      },
      getOwnPropertyDescriptor(proxyTarget, property) {
        return Reflect.getOwnPropertyDescriptor(target2, property);
      }
    });
    return views.buttons;
  };
  const readTrigger = (property) => {
    ensureFresh();
    if (!state.cache.triggers.has(property))
      state.cache.triggers.set(property, evaluateInput(property, getMapping(), state.currentRaw));
    return state.cache.triggers.get(property);
  };
  const getTriggersView = () => {
    if (views.triggers) return views.triggers;
    const target2 = {};
    for (const key of ["lt", "rt"]) {
      Object.defineProperty(target2, key, {
        enumerable: true,
        configurable: true,
        get() {
          return readTrigger(key);
        }
      });
    }
    views.triggers = new Proxy(target2, {
      get(proxyTarget, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        if (property === "toJSON") return () => ({ lt: readTrigger("lt"), rt: readTrigger("rt") });
        if (property === "lt" || property === "rt") return readTrigger(property);
        return void 0;
      },
      has(proxyTarget, property) {
        return property === "toJSON" || property === "lt" || property === "rt";
      },
      ownKeys() {
        return ["lt", "rt"];
      },
      getOwnPropertyDescriptor(proxyTarget, property) {
        return Reflect.getOwnPropertyDescriptor(target2, property);
      }
    });
    return views.triggers;
  };
  const readStick = (side) => {
    ensureFresh();
    if (!state.cache.sticks.has(side))
      state.cache.sticks.set(side, getStick(getMapping(), state.currentRaw, side, context.deadzone));
    return state.cache.sticks.get(side);
  };
  const getSticksView = () => {
    if (views.sticks) return views.sticks;
    const target2 = {};
    for (const key of ["left", "right"]) {
      Object.defineProperty(target2, key, {
        enumerable: true,
        configurable: true,
        get() {
          return readStick(key);
        }
      });
    }
    views.sticks = new Proxy(target2, {
      get(proxyTarget, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        if (property === "toJSON") return () => ({ left: readStick("left"), right: readStick("right") });
        if (property === "left" || property === "right") return readStick(property);
        return void 0;
      },
      has(proxyTarget, property) {
        return property === "toJSON" || property === "left" || property === "right";
      },
      ownKeys() {
        return ["left", "right"];
      },
      getOwnPropertyDescriptor(proxyTarget, property) {
        return Reflect.getOwnPropertyDescriptor(target2, property);
      }
    });
    return views.sticks;
  };
  const getDPadValue = () => {
    if (state.cache.dPadReady) return state.cache.dPad;
    state.cache.dPad = getDPad(getMapping(), state.currentRaw);
    state.cache.dPadReady = true;
    return state.cache.dPad;
  };
  const getEdgeView = (kind) => {
    if (views[kind]) return views[kind];
    views[kind] = new Proxy(
      {},
      {
        get(target2, property) {
          if (typeof property === "symbol" || property === "then") return void 0;
          ensureFresh();
          const extra = state.descriptor.extraButtons;
          const isExtra = !!extra && Object.prototype.hasOwnProperty.call(extra, property);
          if (!isDigitalInput(property) && !isExtra) return void 0;
          const cacheMap = kind === "justPressed" ? state.cache.justPressed : state.cache.justReleased;
          if (!cacheMap.has(property)) {
            let current;
            let previous;
            if (isExtra) {
              const index = extra[property];
              current = readRawButton(state.currentRaw, index).pressed;
              previous = readRawButton(state.prevRaw, index).pressed;
            } else {
              const binding = getMapping()[property];
              current = evalDigital(binding, state.currentRaw);
              previous = evalDigital(binding, state.prevRaw);
            }
            cacheMap.set(property, kind === "justPressed" ? current && !previous : !current && previous);
          }
          return cacheMap.get(property);
        },
        has(target2, property) {
          return isDigitalInput(property);
        },
        ownKeys() {
          return [...DIGITAL_INPUTS];
        },
        getOwnPropertyDescriptor(target2, property) {
          if (isDigitalInput(property)) return { enumerable: true, configurable: true };
          return void 0;
        }
      }
    );
    return views[kind];
  };
  const getRawButtonsView = () => {
    if (views.rawButtons) return views.rawButtons;
    views.rawButtons = new Proxy(
      {},
      {
        get(target2, property) {
          if (typeof property === "symbol") {
            if (property === Symbol.iterator) {
              ensureFresh();
              const buttons = state.currentRaw?.buttons ?? [];
              return buttons[Symbol.iterator].bind(buttons);
            }
            return void 0;
          }
          if (property === "then") return void 0;
          ensureFresh();
          if (property === "length") return state.currentRaw?.buttons?.length ?? 0;
          const index = Number(property);
          if (Number.isInteger(index) && index >= 0) return state.currentRaw?.buttons?.[index];
          return void 0;
        },
        ownKeys() {
          ensureFresh();
          const buttons = state.currentRaw?.buttons ?? [];
          return buttons.map((_, index) => String(index));
        },
        getOwnPropertyDescriptor(target2, property) {
          const index = Number(property);
          if (!Number.isInteger(index) || index < 0) return void 0;
          ensureFresh();
          if (index < (state.currentRaw?.buttons?.length ?? 0))
            return { enumerable: true, configurable: true };
          return void 0;
        },
        has(target2, property) {
          const index = Number(property);
          if (!Number.isInteger(index) || index < 0) return false;
          ensureFresh();
          return index < (state.currentRaw?.buttons?.length ?? 0);
        }
      }
    );
    return views.rawButtons;
  };
  const getRawAxesView = () => {
    if (views.rawAxes) return views.rawAxes;
    views.rawAxes = new Proxy(
      {},
      {
        get(target2, property) {
          if (typeof property === "symbol") {
            if (property === Symbol.iterator) {
              ensureFresh();
              const axes = state.currentRaw?.axes ?? [];
              return axes[Symbol.iterator].bind(axes);
            }
            return void 0;
          }
          if (property === "then") return void 0;
          ensureFresh();
          if (property === "length") return state.currentRaw?.axes?.length ?? 0;
          const index = Number(property);
          if (Number.isInteger(index) && index >= 0) return state.currentRaw?.axes?.[index];
          return void 0;
        },
        ownKeys() {
          ensureFresh();
          const axes = state.currentRaw?.axes ?? [];
          return axes.map((_, index) => String(index));
        },
        getOwnPropertyDescriptor(target2, property) {
          const index = Number(property);
          if (!Number.isInteger(index) || index < 0) return void 0;
          ensureFresh();
          if (index < (state.currentRaw?.axes?.length ?? 0))
            return { enumerable: true, configurable: true };
          return void 0;
        },
        has(target2, property) {
          const index = Number(property);
          if (!Number.isInteger(index) || index < 0) return false;
          ensureFresh();
          return index < (state.currentRaw?.axes?.length ?? 0);
        }
      }
    );
    return views.rawAxes;
  };
  const getRawView = () => {
    if (views.raw) return views.raw;
    views.raw = new Proxy(
      {},
      {
        get(target2, property) {
          if (typeof property === "symbol" || property === "then") return void 0;
          ensureFresh();
          const raw = state.currentRaw;
          if (!raw) return property === "connected" ? false : void 0;
          if (property === "buttons") return getRawButtonsView();
          if (property === "axes") return getRawAxesView();
          return raw[property];
        },
        has(target2, property) {
          if (typeof property === "symbol") return false;
          ensureFresh();
          return !!state.currentRaw && property in state.currentRaw;
        },
        ownKeys() {
          ensureFresh();
          if (!state.currentRaw) return [];
          return Object.keys(state.currentRaw);
        },
        getOwnPropertyDescriptor(target2, property) {
          ensureFresh();
          if (!state.currentRaw || !(property in state.currentRaw)) return void 0;
          return { enumerable: true, configurable: true };
        }
      }
    );
    return views.raw;
  };
  const featureObject = state.descriptor.features ? state.descriptor.features({
    state,
    sample: () => sample(false),
    getRaw: () => state.currentRaw,
    getRawControllers: () => context.getRawControllers()
  }) : null;
  state.featureObject = featureObject;
  const clamp01 = (value) => value < 0 ? 0 : value > 1 ? 1 : value;
  const getActuator = () => {
    const raw = state.currentRaw;
    if (!raw) return null;
    return raw.vibrationActuator ?? raw.hapticActuators?.[0] ?? null;
  };
  const getSupportedEffects = (actuator) => {
    if (!actuator) return [];
    if (Array.isArray(actuator.effects)) return [...actuator.effects];
    if (typeof actuator.playEffect === "function") return ["dual-rumble"];
    if (typeof actuator.pulse === "function") return ["dual-rumble"];
    return [];
  };
  const normalizeRumbleParams = (params) => {
    const source = params && typeof params === "object" ? params : {};
    const result = {
      startDelay: Number.isFinite(source.startDelay) ? Math.max(0, source.startDelay) : 0,
      duration: Number.isFinite(source.duration) ? Math.max(0, source.duration) : 200,
      strongMagnitude: clamp01(Number.isFinite(source.strongMagnitude) ? source.strongMagnitude : 0.5),
      weakMagnitude: clamp01(Number.isFinite(source.weakMagnitude) ? source.weakMagnitude : 0.5)
    };
    if (Number.isFinite(source.leftTrigger)) result.leftTrigger = clamp01(source.leftTrigger);
    if (Number.isFinite(source.rightTrigger)) result.rightTrigger = clamp01(source.rightTrigger);
    return result;
  };
  const playHaptics = async (effectType = "dual-rumble", params = {}) => {
    ensureFresh();
    const actuator = getActuator();
    if (!actuator) return false;
    const normalized = normalizeRumbleParams(params);
    if (typeof actuator.playEffect === "function") {
      if (!getSupportedEffects(actuator).includes(effectType)) return false;
      const result = await actuator.playEffect(effectType, normalized);
      return result !== false;
    }
    if (typeof actuator.pulse === "function" && effectType === "dual-rumble") {
      const result = await actuator.pulse(normalized.strongMagnitude, normalized.duration);
      return result !== false;
    }
    return false;
  };
  const stopHaptics = async () => {
    ensureFresh();
    const actuator = getActuator();
    if (!actuator) return false;
    if (typeof actuator.reset === "function") {
      await actuator.reset();
      return true;
    }
    if (typeof actuator.playEffect === "function" && getSupportedEffects(actuator).includes("dual-rumble")) {
      await actuator.playEffect("dual-rumble", {
        startDelay: 0,
        duration: 1,
        strongMagnitude: 0,
        weakMagnitude: 0
      });
      return true;
    }
    return false;
  };
  const hapticsView = {
    get supported() {
      ensureFresh();
      const actuator = getActuator();
      return !!actuator && getSupportedEffects(actuator).length > 0;
    },
    get effects() {
      ensureFresh();
      return getSupportedEffects(getActuator());
    },
    play: playHaptics,
    stop: stopHaptics
  };
  const rumble = (params) => playHaptics("dual-rumble", params);
  const getControllerName = () => state.descriptor.fingerprint?.name || state.descriptor.details?.name || "";
  const baseProperties = /* @__PURE__ */ new Set([
    "id",
    "index",
    "connected",
    "type",
    "name",
    "fingerprint",
    "fingerprintKey",
    "platform",
    "mappingSource",
    "baseMappingSource",
    "mapping",
    "unresolvedInputs",
    "details",
    "buttons",
    "triggers",
    "sticks",
    "dPad",
    "justPressed",
    "justReleased",
    "raw",
    "haptics",
    "rumble"
  ]);
  const buildSnapshot = () => {
    ensureFresh();
    const mapping = getMapping();
    const buttons = {};
    for (const name of DIGITAL_INPUTS)
      buttons[name] = evalDigital(mapping[name], state.currentRaw);
    if (state.descriptor.extraButtons) {
      for (const [name, index] of Object.entries(state.descriptor.extraButtons))
        buttons[name] = readRawButton(state.currentRaw, index).pressed;
    }
    const triggers = {
      lt: evaluateInput("lt", mapping, state.currentRaw),
      rt: evaluateInput("rt", mapping, state.currentRaw)
    };
    const sticks = {
      left: getStick(mapping, state.currentRaw, "left", context.deadzone),
      right: getStick(mapping, state.currentRaw, "right", context.deadzone)
    };
    const dPad = getDPad(mapping, state.currentRaw);
    const raw = state.currentRaw ? {
      index: state.currentRaw.index,
      id: state.currentRaw.id,
      mapping: state.currentRaw.mapping,
      connected: state.currentRaw.connected,
      timestamp: state.currentRaw.timestamp,
      buttons: state.currentRaw.buttons.map((button3) => ({
        pressed: button3.pressed,
        value: button3.value
      })),
      axes: [...state.currentRaw.axes]
    } : null;
    return {
      id: state.gamepadId,
      index: state.index,
      connected: state.connected,
      type: state.descriptor.type,
      name: getControllerName(),
      fingerprint: state.descriptor.fingerprint,
      fingerprintKey: state.descriptor.fingerprintKey,
      platform: state.descriptor.platform,
      mappingSource: Object.keys(state.overrides).length > 0 ? "user" : state.descriptor.source,
      baseMappingSource: state.descriptor.source,
      mapping: cloneMapping(mapping),
      unresolvedInputs: getUnresolved(),
      details: { ...state.descriptor.details },
      buttons,
      triggers,
      sticks,
      dPad,
      raw,
      haptics: {
        supported: !!getActuator() && getSupportedEffects(getActuator()).length > 0,
        effects: getSupportedEffects(getActuator())
      }
    };
  };
  const toJSON = () => buildSnapshot();
  const readProperty = (property) => {
    if (property === "toJSON") return toJSON;
    ensureFresh();
    switch (property) {
      case "id":
        return state.gamepadId;
      case "index":
        return state.index;
      case "connected":
        return state.connected;
      case "type":
        return state.descriptor.type;
      case "name":
        return getControllerName();
      case "fingerprint":
        return state.descriptor.fingerprint;
      case "fingerprintKey":
        return state.descriptor.fingerprintKey;
      case "platform":
        return state.descriptor.platform;
      case "mappingSource":
        return Object.keys(state.overrides).length > 0 ? "user" : state.descriptor.source;
      case "baseMappingSource":
        return state.descriptor.source;
      case "mapping":
        return cloneMapping(getMapping());
      case "unresolvedInputs":
        return getUnresolved();
      case "details":
        return { ...state.descriptor.details };
      case "buttons":
        return getButtonsView();
      case "triggers":
        return getTriggersView();
      case "sticks":
        return getSticksView();
      case "dPad":
        return getDPadValue();
      case "justPressed":
        return getEdgeView("justPressed");
      case "justReleased":
        return getEdgeView("justReleased");
      case "raw":
        return getRawView();
      case "haptics":
        return hapticsView;
      case "rumble":
        return rumble;
      default: {
        if (featureObject && Object.prototype.hasOwnProperty.call(featureObject, property))
          return featureObject[property];
        return void 0;
      }
    }
  };
  const featureKeys = featureObject ? Object.keys(featureObject) : [];
  const target = {};
  for (const property of [...baseProperties, ...featureKeys]) {
    Object.defineProperty(target, property, {
      enumerable: true,
      configurable: true,
      get() {
        return readProperty(property);
      }
    });
  }
  Object.defineProperty(target, "toJSON", {
    value: toJSON,
    enumerable: false,
    configurable: true
  });
  const proxy = new Proxy(target, {
    get(proxyTarget, property) {
      if (typeof property === "symbol") {
        if (property === Symbol.toStringTag) return "LuxController";
        if (property === /* @__PURE__ */ Symbol.for("nodejs.util.inspect.custom")) return () => buildSnapshot();
        return void 0;
      }
      if (property === "then") return void 0;
      return readProperty(property);
    },
    has(proxyTarget, property) {
      if (typeof property === "symbol") return false;
      if (property === "toJSON" || baseProperties.has(property)) return true;
      return !!featureObject && Object.prototype.hasOwnProperty.call(featureObject, property);
    },
    ownKeys() {
      return [...baseProperties, ...featureKeys];
    },
    getOwnPropertyDescriptor(proxyTarget, property) {
      if (typeof property === "symbol") return void 0;
      if (property === "toJSON")
        return { enumerable: false, configurable: true, value: toJSON, writable: false };
      if (baseProperties.has(property) || featureKeys.includes(property)) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
        if (descriptor) return descriptor;
      }
      return void 0;
    }
  });
  const internal = {
    state,
    sample(force = true) {
      return sample(force);
    },
    getRaw: () => state.currentRaw,
    getRawControllers: () => context.getRawControllers(),
    getMapping: () => cloneMapping(getMapping()),
    getBaseMapping: () => cloneMapping(state.baseMapping),
    getOverrides: () => cloneMapping(state.overrides),
    getFingerprint: () => state.descriptor.fingerprint,
    getFingerprintKey: () => state.descriptor.fingerprintKey,
    getDeviceInfo: () => {
      const info = {
        id: state.gamepadId,
        name: state.descriptor.fingerprint?.name || state.descriptor.details?.name || "",
        type: state.descriptor.type,
        platform: state.descriptor.platform,
        fingerprint: state.descriptor.fingerprintKey
      };
      if (state.descriptor.fingerprint?.vendor) info.vendor = state.descriptor.fingerprint.vendor;
      if (state.descriptor.fingerprint?.product) info.product = state.descriptor.fingerprint.product;
      return info;
    },
    setOverride(name, binding) {
      state.overrides[name] = binding === null ? null : cloneBinding(binding);
      bumpState(state);
    },
    removeOverride(name) {
      if (!Object.prototype.hasOwnProperty.call(state.overrides, name)) return false;
      delete state.overrides[name];
      bumpState(state);
      return true;
    },
    resetOverrides() {
      state.overrides = {};
      bumpState(state);
    },
    replaceOverrides(overrides) {
      const next = {};
      for (const [name, binding] of Object.entries(overrides ?? {})) {
        next[name] = binding === null ? null : cloneBinding(binding);
      }
      state.overrides = next;
      bumpState(state);
    },
    get deadzone() {
      return context.deadzone;
    }
  };
  setControllerInternal(proxy, internal);
  return proxy;
}
function bumpState(state) {
  state.version++;
  state.cache = createCache();
}
function createLuxPad(options = {}) {
  if (typeof options !== "object" || options === null) options = {};
  const navigatorImpl = options.navigator ?? globalThis.navigator;
  if (!navigatorImpl || typeof navigatorImpl.getGamepads !== "function")
    throw new Error("Your browser does not support the Gamepad API.");
  const windowImpl = options.window ?? globalThis.window ?? null;
  let database = normalizeDatabase(options.database ?? null);
  const definitions = normalizeDefinitions(options.definitions);
  const standardMapping = options.standardMapping !== false;
  const sampleInterval = Number.isFinite(options.sampleInterval) ? Math.max(0, options.sampleInterval) : Number.isFinite(options.refreshRate) ? Math.max(0, options.refreshRate) : 16;
  const deadzone = Number.isFinite(options.deadzone) ? options.deadzone : 0.12;
  if (deadzone < 0 || deadzone >= 1) throw new Error("Deadzone must be between 0 and 1");
  const now = typeof options.now === "function" ? options.now : () => globalThis.performance?.now ? globalThis.performance.now() : Date.now();
  const platformOption = typeof options.platform === "string" ? options.platform : "";
  const controllerStates = /* @__PURE__ */ new Map();
  const snapshot = {
    raw: null,
    time: -Infinity,
    gamepads: [],
    initialized: false
  };
  const listeners = {
    controller: [],
    connect: [],
    controllerDisconnected: [],
    disconnect: []
  };
  const subscribers = /* @__PURE__ */ new Set();
  let destroyed = false;
  let frameLoop = null;
  let frameLoopIsInterval = false;
  let frameRequest = null;
  const listControllers = () => [...controllerStates.values()].sort((a, b) => a.index - b.index).map((state) => state.proxy);
  const safeEmit = (eventName, value) => {
    for (const listener of [...listeners[eventName]]) {
      try {
        listener(value);
      } catch (error) {
        if (typeof console !== "undefined" && console.error) console.error(error);
      }
    }
  };
  const emitConnect = (controller) => {
    safeEmit("controller", controller);
    safeEmit("connect", controller);
  };
  const emitDisconnect = (controller) => {
    safeEmit("controllerDisconnected", controller);
    safeEmit("disconnect", controller);
  };
  const context = {
    deadzone,
    isDestroyed: () => destroyed,
    getRawControllers: () => snapshot.gamepads,
    sample: (force = false) => sample(force)
  };
  const createState = (raw) => {
    const descriptor = resolveControllerDescriptor({
      gamepad: raw,
      database,
      definitions,
      platform: platformOption,
      navigatorImpl,
      standardMapping
    });
    const state = {
      index: raw.index,
      gamepadId: raw.id,
      descriptor,
      baseMapping: descriptor.mapping,
      overrides: {},
      currentRaw: raw,
      prevRaw: raw,
      version: 1,
      connected: true,
      cache: createCache(),
      featureObject: null,
      proxy: null
    };
    state.proxy = createControllerProxy(state, context);
    return state;
  };
  const sample = (force = false, sampleOptions = {}) => {
    if (destroyed) return snapshot;
    const currentTime = now();
    const age = currentTime - snapshot.time;
    if (!force && snapshot.raw !== null && age >= 0 && age < sampleInterval) return snapshot;
    const gamepads = readGamepads(navigatorImpl);
    const wasInitialized = snapshot.initialized;
    snapshot.raw = gamepads;
    snapshot.time = currentTime;
    snapshot.gamepads = gamepads;
    snapshot.initialized = true;
    const byIndex = new Map(gamepads.map((gamepad) => [gamepad.index, gamepad]));
    for (const [index, state] of [...controllerStates.entries()]) {
      const next = byIndex.get(index);
      if (!next || next.id !== state.gamepadId) {
        controllerStates.delete(index);
        state.connected = false;
        state.currentRaw = null;
        state.prevRaw = null;
        bumpState(state);
        if (wasInitialized || sampleOptions.emitConnect) emitDisconnect(state.proxy);
      }
    }
    for (const raw of gamepads) {
      const existing = controllerStates.get(raw.index);
      if (!existing) {
        const state = createState(raw);
        controllerStates.set(raw.index, state);
        if (wasInitialized || sampleOptions.emitConnect) emitConnect(state.proxy);
      } else if (existing.gamepadId === raw.id) {
        existing.prevRaw = existing.currentRaw;
        existing.currentRaw = raw;
        existing.connected = true;
        bumpState(existing);
      }
    }
    return snapshot;
  };
  const getEffectiveControllers = () => {
    sample(false);
    return listControllers();
  };
  const findControllers = (search = null, controllers = null) => {
    const pool = controllers === null ? getEffectiveControllers() : controllers;
    if (search === null || search === void 0) return pool.slice();
    if (typeof search !== "object" || Array.isArray(search))
      throw new Error("Search must be an object or null");
    const queries = Object.entries(search);
    return pool.filter((controller) => {
      if (!controller) return false;
      return queries.every(([property, value]) => deepEqual(controller[property], value));
    });
  };
  const findController = (search = null, controllers = null) => findControllers(search, controllers)[0] ?? null;
  const addEventListener = (eventName, callback) => {
    if (!Object.prototype.hasOwnProperty.call(listeners, eventName))
      throw new Error("Invalid Event Name");
    if (typeof callback !== "function") throw new Error("Callback must be a function");
    const list = listeners[eventName];
    if (!list.includes(callback)) list.push(callback);
    return () => removeEventListener(eventName, callback);
  };
  const removeEventListener = (eventName, callback) => {
    if (!Object.prototype.hasOwnProperty.call(listeners, eventName))
      throw new Error("Invalid Event Name");
    if (typeof callback !== "function") throw new Error("Callback must be a function");
    const list = listeners[eventName];
    const index = list.indexOf(callback);
    if (index >= 0) list.splice(index, 1);
  };
  const waitForController = (search = null, waitOptions = {}) => {
    const timeout = waitOptions.timeout ?? 3e4;
    const signal = waitOptions.signal ?? null;
    if (signal?.aborted) return Promise.reject(abortError());
    const existing = findController(search);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        removeEventListener("controller", onController);
        if (timer !== null) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      };
      const finishResolve = (controller) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(controller);
      };
      const finishReject = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onController = (controller) => {
        const match = findController(search, [controller]);
        if (match) finishResolve(match);
      };
      const onAbort = signal ? () => finishReject(abortError()) : null;
      addEventListener("controller", onController);
      if (signal && onAbort) signal.addEventListener("abort", onAbort, { once: true });
      if (Number.isFinite(timeout) && timeout > 0) {
        timer = setTimeout(() => {
          const error = new Error(
            `Timed out after ${timeout / 1e3} seconds (this can be configured)`
          );
          error.name = "TimeoutError";
          finishReject(error);
        }, timeout);
      }
    });
  };
  const tickSubscribers = () => {
    if (destroyed) return;
    sample(true);
    const controllers = listControllers();
    for (const callback of [...subscribers]) {
      try {
        callback(controllers);
      } catch (error) {
        if (typeof console !== "undefined" && console.error) console.error(error);
      }
    }
  };
  const startFrameLoop = () => {
    if (frameLoop !== null || destroyed) return;
    const raf = typeof options.requestAnimationFrame === "function" && options.requestAnimationFrame || (windowImpl && typeof windowImpl.requestAnimationFrame === "function" ? windowImpl.requestAnimationFrame.bind(windowImpl) : typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null);
    if (raf) {
      frameLoopIsInterval = false;
      const step = () => {
        if (subscribers.size === 0 || destroyed) {
          frameLoop = null;
          frameRequest = null;
          return;
        }
        tickSubscribers();
        frameRequest = raf(step);
        frameLoop = frameRequest;
      };
      frameRequest = raf(step);
      frameLoop = frameRequest;
    } else {
      frameLoopIsInterval = true;
      frameLoop = setInterval(tickSubscribers, Math.max(1, sampleInterval || 16));
    }
  };
  const stopFrameLoop = () => {
    if (frameLoop === null) return;
    if (frameLoopIsInterval) clearInterval(frameLoop);
    else {
      const cancel = typeof options.cancelAnimationFrame === "function" && options.cancelAnimationFrame || (windowImpl && typeof windowImpl.cancelAnimationFrame === "function" ? windowImpl.cancelAnimationFrame.bind(windowImpl) : typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame.bind(globalThis) : null);
      if (cancel) cancel(frameRequest ?? frameLoop);
    }
    frameLoop = null;
    frameRequest = null;
  };
  const subscribe = (callback) => {
    if (typeof callback !== "function") throw new Error("Callback must be a function");
    subscribers.add(callback);
    if (subscribers.size === 1) startFrameLoop();
    return () => {
      subscribers.delete(callback);
      if (subscribers.size === 0) stopFrameLoop();
    };
  };
  const handleGamepadEvent = () => {
    if (destroyed) return;
    sample(true, { emitConnect: true });
    if (typeof queueMicrotask === "function") {
      queueMicrotask(() => {
        if (!destroyed) sample(true, { emitConnect: true });
      });
    }
  };
  if (windowImpl && typeof windowImpl.addEventListener === "function") {
    windowImpl.addEventListener("gamepadconnected", handleGamepadEvent);
    windowImpl.addEventListener("gamepaddisconnected", handleGamepadEvent);
  }
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    stopFrameLoop();
    subscribers.clear();
    for (const list of Object.values(listeners)) list.length = 0;
    if (windowImpl && typeof windowImpl.removeEventListener === "function") {
      windowImpl.removeEventListener("gamepadconnected", handleGamepadEvent);
      windowImpl.removeEventListener("gamepaddisconnected", handleGamepadEvent);
    }
    for (const state of controllerStates.values()) {
      state.connected = false;
      state.currentRaw = null;
      state.prevRaw = null;
      bumpState(state);
    }
    controllerStates.clear();
  };
  const setDatabase = (nextDatabase) => {
    database = normalizeDatabase(nextDatabase);
    for (const state of controllerStates.values()) {
      const raw = state.currentRaw;
      if (!raw) continue;
      const descriptor = resolveControllerDescriptor({
        gamepad: raw,
        database,
        definitions,
        platform: platformOption,
        navigatorImpl,
        standardMapping
      });
      state.descriptor = descriptor;
      state.baseMapping = descriptor.mapping;
      bumpState(state);
    }
  };
  return {
    get controllers() {
      return getEffectiveControllers();
    },
    getControllers: getEffectiveControllers,
    findControllers,
    findController,
    waitForController,
    addEventListener,
    removeEventListener,
    on: addEventListener,
    off: removeEventListener,
    onController: (callback) => addEventListener("controller", callback),
    onGamepad: (callback) => addEventListener("controller", callback),
    subscribe,
    refresh: () => sample(true),
    setDatabase,
    destroy,
    get destroyed() {
      return destroyed;
    },
    get sampleInterval() {
      return sampleInterval;
    },
    get deadzone() {
      return deadzone;
    }
  };
}

// source/controllers/builtins.js
var button2 = (index) => ({ type: "button", index });
var analogButton2 = (index) => ({ type: "button", index, analog: true });
var axis2 = (index) => ({ type: "axis", index });
var legacyHatAxis = (index, direction) => ({ type: "legacyHatAxis", index, direction });
function wiiStick(raw, xIndex, yIndex, deadzone) {
  let x = readRawAxis(raw, xIndex);
  let y = readRawAxis(raw, yIndex);
  if (Math.abs(x) <= deadzone) x = 0;
  if (Math.abs(y) <= deadzone) y = 0;
  return { x, y };
}
function createWiiRemoteFeatures(context) {
  const wiiRegex = /Mayflash Wiimote/i;
  const nunchuck = new Proxy(
    {},
    {
      get(target, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        context.sample();
        const raw = context.getRaw();
        if (property === "Z") return readRawButton(raw, 6).pressed;
        if (property === "C") return readRawButton(raw, 7).pressed;
        if (property === "stick") return wiiStick(raw, 0, 1, 0.1);
        return void 0;
      },
      has(target, property) {
        return property === "Z" || property === "C" || property === "stick";
      },
      ownKeys() {
        return ["Z", "C", "stick"];
      },
      getOwnPropertyDescriptor(target, property) {
        if (property === "Z" || property === "C" || property === "stick")
          return { enumerable: true, configurable: true };
        return void 0;
      }
    }
  );
  const aim = new Proxy(
    {},
    {
      get(target, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        context.sample();
        const raw = context.getRaw();
        if (property === "x" || property === "y" || property === "aiming") {
          let x = readRawAxis(raw, 2);
          let y = readRawAxis(raw, 5);
          const deadzone = 0.01;
          if (Math.abs(x) < deadzone) x = 0;
          if (Math.abs(y) < deadzone) y = 0;
          const aiming = x !== 0 || y !== 0;
          if (property === "x") return x;
          if (property === "y") return y;
          return aiming;
        }
        return void 0;
      },
      has(target, property) {
        return property === "x" || property === "y" || property === "aiming";
      },
      ownKeys() {
        return ["x", "y", "aiming"];
      },
      getOwnPropertyDescriptor(target, property) {
        if (property === "x" || property === "y" || property === "aiming")
          return { enumerable: true, configurable: true };
        return void 0;
      }
    }
  );
  const featureObject = {};
  Object.defineProperty(featureObject, "playerNumber", {
    enumerable: true,
    get() {
      context.sample();
      const rawControllers = context.getRawControllers();
      const wiiRemotes = rawControllers.filter((raw2) => raw2 && wiiRegex.test(raw2.id));
      const raw = context.getRaw();
      if (wiiRemotes.length === 4) {
        const index = wiiRemotes.findIndex((candidate) => candidate.index === raw?.index);
        if (index >= 0) return 4 - index;
      }
      return "unknown";
    }
  });
  featureObject.nunchuck = nunchuck;
  featureObject.aim = aim;
  return featureObject;
}
var BUILTIN_DEFINITIONS = Object.freeze([
  Object.freeze({
    type: "xbox 360",
    match: /(XInput STANDARD GAMEPAD|Xbox 360.*Controller)/i,
    mapping: STANDARD_MAPPING,
    details: Object.freeze({ manufacturer: "Microsoft" })
  }),
  Object.freeze({
    type: "nintendo switch gamecube pro",
    match: /(Fight Pad Pro.*Nintendo Switch|Nintendo Switch.*Fight Pad Pro)/i,
    mapping: Object.freeze({
      a: button2(2),
      b: button2(1),
      x: button2(3),
      y: button2(0),
      lb: button2(4),
      rb: button2(5),
      lt: analogButton2(6),
      rt: analogButton2(7),
      back: button2(8),
      start: button2(9),
      ls: button2(10),
      rs: button2(11),
      guide: button2(12),
      misc1: button2(13),
      leftStickX: axis2(0),
      leftStickY: axis2(1),
      rightStickX: axis2(2),
      rightStickY: axis2(6),
      dpadUp: legacyHatAxis(9, "up"),
      dpadDown: legacyHatAxis(9, "down"),
      dpadLeft: legacyHatAxis(9, "left"),
      dpadRight: legacyHatAxis(9, "right")
    })
  }),
  Object.freeze({
    type: "wii remote",
    match: /Mayflash Wiimote/i,
    mapping: Object.freeze({
      a: button2(2),
      b: button2(3),
      back: button2(4),
      start: button2(5),
      guide: button2(11),
      dpadUp: legacyHatAxis(9, "up"),
      dpadDown: legacyHatAxis(9, "down"),
      dpadLeft: legacyHatAxis(9, "left"),
      dpadRight: legacyHatAxis(9, "right")
    }),
    extraButtons: Object.freeze({ "1": 0, "2": 1, "-": 4, "+": 5, Home: 11 }),
    details: Object.freeze({ manufacturer: "Mayflash" }),
    features: createWiiRemoteFeatures
  })
]);

// source/sdl/generated.js
var SDL_DB_META = { "source": "https://github.com/mdqinc/SDL_GameControllerDB", "format": "SDL 2.0.16", "license": "zlib", "rows": 2302, "uniqueMappings": 880, "fetchedAt": "2026-12-17T09:00:53.806Z", "url": "https://raw.githubusercontent.com/mdqinc/SDL_GameControllerDB/master/gamecontrollerdb.txt" };
var SDL_DB_PLATFORMS = ["Windows", "Mac OS X", "Linux", "Android", "iOS"];
var SDL_DB_NAMES = ["3 In 1 Conversion Box", "3dRudder Foot Motion Controller", "4Play Adapter", "8BitDo 64", "8BitDo Adapter", "8BitDo Adapter 2", "8BitDo Dogbone", "8BitDo F30", "8BitDo F30 Arcade Stick", "8BitDo F30 Pro", "8BitDo FC30 Pro", "8BitDo GameCube", "8BitDo Lite 2", "8BitDo Lite SE", "8BitDo M30", "8BitDo Micro", "8BitDo N30", "8BitDo N30 Pro", "8BitDo N30 Pro 2", "8BitDo N64", "8BitDo NEOGEO", "8BitDo NES30", "8BitDo NES30 Pro", "8BitDo P30", "8BitDo Pro 2", "8BitDo Pro 3", "8BitDo Receiver", "8BitDo S30", "8BitDo SF30", "8BitDo SF30 Pro", "8BitDo SFC30", "8BitDo SN30", "8BitDo SN30 Pro", "8BitDo SN30 Pro Plus", "8BitDo Ultimate", "8BitDo Ultimate 2", "8BitDo Ultimate 2C", "8BitDo Ultimate C", "8BitDo Xbox One SN30 Pro", "8BitDo Zero", "8BitDo Zero 2", "Acme GA02", "Acrux", "Acteck AGJ 3200", "ADT1", "Afterglow Deluxe Nintendo Switch Controller", "Afterglow PS3 Controller", "Afterglow Xbox Controller", "Akishop Customs PS360 Fightstick", "Alienware Dual Compatible PlayStation Controller", "Amazon Luna Controller", "Anbernic Game Pad", "Anbernic RG P01", "Aquaplus Piece", "Arcade", "Armor 3", "ASCII Seamic Controller", "Astro C40 TR PS4 Controller", "Astro City Mini", "ASUS ROG Kunai 3", "Atari CX Controller", "Atari VCS Classic Controller", "Atari VCS Modern Controller", "AtGames Legends Gamer Pro", "Backbone One", "Batarang", "Batarang PlayStation Controller", "Battalife Joystick", "Battlefield 4 PS3 Controller", "BB 070", "BDA PS4 Fightpad", "Beitong G3", "Belkin Nostromo N40", "Belkin Nostromo N45", "Betop 2126F", "Betop BFM", "Betop Controller", "BF One", "Bigben", "Bigben PS3 Controller", "Brook Mars PS4 Controller", "Brook PS2 Adapter", "Brook Super Converter", "BSP Y04", "Buffalo BSGP1601 Series", "Capcom Home Arcade Controller", "ChillStream", "Cideko AK08b", "Cobra", "Competition Pro", "CronusMax Adapter", "Cthulhu", "Cyber Gadget GameCube Controller", "Cyborg", "Cyborg V.3 Rumble", "DA Leader", "Datel Arcade Stick", "Defender Game Racer X7", "Dual Box Wii", "Dual Plus PlayStation Adapter", "Dual Power", "Dual Power 3", "Dual Trigger", "Dual Vibration Stick", "DualForce", "EA Sports PS3 Controller", "Easy Grip", "EasySMX Controller", "Elecom DUX60 MMO", "Elecom Gamepad", "Elecom JC-U609", "Elecom JC-U909Z", "Elecom JC-U911", "Elecom P301U PlayStation Adapter", "Elecom PlayStation Adapter", "Elecom U1012", "Elecom U3613M", "Elecom U3912T", "Elecom U4013S", "Elecom U4113", "Elecom U4113S", "Elecom W01U", "Eliminator AfterShock", "Elite", "EMS Production PS2 Adapter", "EMS TrioLinker Plus II", "ESM 9110", "Essential", "EXEQ", "EXEQ RF Gamepad", "Faceoff Deluxe Nintendo Switch Controller", "Faceoff Deluxe Pro Nintendo Switch Controller", "Faceoff Pro Nintendo Switch Controller", "FC30 Pro", "FC801", "FF GP1", "Fightpad", "Fightpad TE", "Final Fantasy XIV Online Controller", "Firestorm", "Firestorm 2", "Firestorm D3", "Flydigi Apex", "Flydigi Vader 2", "Flydigi Vader 5S Pro", "Game VIB Joystick", "GameCube Adapter", "GameCube Controller", "Gamepad 3 Turbo", "GameSir G3", "GameSir G3w", "GameSir G4", "Gamesir G5", "GameSir G7 Pro", "GameSir T3 2.02", "GameSir T4 Kaleid", "GameSir Tegenaria Lite", "GameSir X5 Lite", "Gamester", "GameStick Controller", "GameStop", "GameStop PS4 Fun Controller", "Gametel GT004 01", "Gamo2 Divaller", "Gator Claw", "Genius", "Genius Maxfire Blaze 3", "Genius Maxfire Grandias 12", "Genius MaxFire Grandias 12V", "GGE909 Recoil", "Gioteck PlayStation Controller", "Gioteck PS3 Controller", "Gioteck VX2 PlayStation Controller", "Google Stadia Controller", "GP XID", "GPD Win", "GPX", "Gravis Destroyer Tilt", "Gravis Eliminator Pro", "Gravis GamePad Pro", "GreenAsia Controller", "GameSir T2a", "Hama Scorpad", "Hand Held Legend GC Ultimate", "Hand Held Legend ProGCC", "Hatsune Miku Sho PS3 Controller", "Havit HV G60", "HEXT", "HitBox Edition Cthulhu", "HJD X", "Hori DOA", "Hori Fighting Commander 2016 PS3 Controller", "Hori Fighting Commander 3", "Hori Fighting Commander 3 Pro", "Hori Fighting Commander 4 PS3 Controller", "Hori Fighting Commander 4 PS4 Controller", "Hori Fighting Commander 5", "Hori Fighting Commander Octa", "Hori Fighting Commander PS3 Controller", "Hori Fighting Commander Xbox 360 Controller", "Hori Mini 4 PS3 Fightstick", "Hori Mini 4 PS4 Fightstick", "Hori Fightstick", "Hori Fightstick 3W", "Hori Fightstick 4", "Hori Fightstick EX2", "Hori Fightstick Mini", "Hori Fightstick Mini 3", "Hori Fightstick V3", "Hori Grip TAC4", "Hori Miku Project Diva X HD PS4 Controller", "Hori Mini Hatsune Miku FT", "Hori Pad 3", "Hori Pad 3 Turbo", "Hori Pad A", "Hori PC Engine Mini Controller", "Hori Pokken Tournament DX Pro", "Hori PS4 Controller Light", "Hori Real Arcade Pro 3", "Hori Real Arcade Pro 3P", "Hori Real Arcade Pro 3W", "Hori Real Arcade Pro 4", "Hori Real Arcade Pro 4 VLX", "Hori Real Arcade Pro N3", "Hori Real Arcade Pro N4", "Hori Real Arcade Pro P4", "Hori Real Arcade Pro S", "Hori Real Arcade Pro V3", "Hori Real Arcade Pro V4", "Hori Real Arcade Pro VHS", "Hori Real Arcade Pro VX", "Hori TAC Pro", "Hori Taiko Controller", "Horipad 3TP", "Horipad 3W", "Horipad 4 FPS", "Horipad 4 PS3 Controller", "Horipad 4 PS4 Controller", "Horipad A", "Horipad EXT2", "Horipad Mini 4", "Horipad Nintendo Switch Controller", "Horipad O Nintendo Switch 2 Controller", "Horipad One", "Horipad Steam Controller", "Horipad Switch", "Hyperkin Admiral N64 Controller", "Hyperkin N64 Adapter", "Hyperkin RetroN Sq", "Hyperkin Scout", "Hyperkin Scout Premium SNES Controller", "Hyperkin Trooper 2", "HyperX Clutch", "iBuffalo AC02 Arcade Stick", "iBuffalo BSGP1204 Series", "iBuffalo BSGP1204P Series", "iDroidCon", "iDroidCon Controller", "iGUGU Gamecore", "Impact Black", "Injustice PS3 Fightstick", "InterAct ActionPad", "InterAct AxisPad", "Interact GoPad", "InterAct Hammerhead", "InterAct Hammerhead FX", "InterAct ProPad", "Ipega Controller", "Ipega PG9023", "Ipega PG9087", "Joypad Adapter", "Joypad Alpha Shock", "Joytech JS-112", "JPD FFB", "JYS Adapter", "KADE", "Keio", "KidzPlay Adventure PlayStation Controller", "King PS3 Controller", "Leadership", "Logic3", "Logitech ChillStream", "Logitech Cordless Precision", "Logitech Dual Action", "Logitech F310", "Logitech F510", "Logitech F710", "Logitech Precision", "Logitech WingMan", "Logitech WingMan Action Pad", "Logitech WingMan Cordless", "Logitech WingMan RumblePad", "Lynx", "M64 Pro Controller", "Macally", "Mad Catz Alpha PS3 Fightstick", "Mad Catz Arcade TES Plus PS3 Fightstick", "Mad Catz Arcade TES PS3 Fightstick", "Mad Catz CTRLR", "Mad Catz Fightpad Pro PS3 Controller", "Mad Catz Fightpad Pro PS4 Controller", "Mad Catz Fightstick TE", "Mad Catz Micro CTRLR", "Mad Catz PlayStation Brawlpad", "Mad Catz PlayStation Fightstick", "Mad Catz PS3 Controller", "Mad Catz SFIV PS3 Fightstick", "Mad Catz SFV Arcade Alpha PS4 Fightstick", "Mad Catz Street Fighter 4 Xbox 360 Fightstick", "Mad Catz TE2 PS3 Fightstick", "Mad Catz TE2 PS4 Fightstick", "Mad Catz TES PS3 Fightstick", "Mad Catz TES PS4 Fightstick", "Matricom", "MaxJoypad Virtual Gamepad", "Mayflash Arcade Stick", "Mayflash F101", "Mayflash F300 Arcade Stick", "Mayflash F300 Elite Arcade Stick", "Mayflash GameCube Adapter", "Mayflash GameCube Controller", "Mayflash Magic NS", "Mayflash N64 Adapter", "Mayflash Saturn Adapter", "Mayflash Wii Classic Adapter", "Mayflash Wii DolphinBar", "Mayflash Wii U Pro Adapter", "Mega Drive Controller", "Microsoft Dual Strike", "Microsoft SideWinder", "Microsoft SideWinder Freestyle Pro", "Microsoft SideWinder Plug and Play", "Miller Lite Cantroller", "MLG", "MLG Fightstick TE", "MLG PS3 Controller", "Mobapad Chitu HD", "Mocute M053", "Moga 2", "Moga Pro", "Moga XP5A Plus", "Moga XP5X Plus", "MP 8866 Super Dual Box", "MUSIA PlayStation 2 Input Display", "N64 Adaptoid", "Nacon GC100XF", "Nacon GC101 1.03", "Nacon GC400ES", "Nacon Revolution 3 PS4 Controller", "Nacon Revolution 5 Pro", "Nacon Revolution Infinity PS4 Controller", "Nacon Revolution Unlimited Pro Controller", "Nebular", "NeGcon Adapter", "NEO SE", "NeoGeo X Arcade Stick", "NES Adapter", "NES Controller", "NEXiLUX GameCube Adapter", "NEXT SNES Controller", "Nexus", "NGDS", "Nintendo Switch", "Nintendo Switch 2 Pro Controller", "Nintendo Switch Joy-Con (L)", "Nintendo Switch Joy-Con (R)", "Nintendo Switch Pro Controller", "NSO GameCube Controller", "NSO N64 Controller", "NSO SNES Controller", "NVIDIA Controller", "NVIDIA Shield", "NVIDIA Virtual", "Nyko Airflo EX", "Nyko Airflo PS3 Controller", "Nyko Airflo Xbox Controller", "Nyko Playpad", "Onlive Controller", "Onyx", "Onza CE", "Onza TE", "OPP PS3 Controller", "Orange Controller", "OrangeFox86 DreamPicoPort", "OUYA Controller", "P4 Gamepad", "PC Controller", "PDP Afterglow Wave Nintendo Switch Controller", "PDP Fightpad Pro GameCube Controller", "PDP PS3 Versus Fighting", "PDP Realmz Nintendo Switch Controller", "PlaySega", "PowerA Advantage Nintendo Switch 2 Controller", "PowerA Core Controller", "PowerA Fusion Nintendo Switch Arcade Stick", "PowerA Fusion Nintendo Switch Fight Pad", "PowerA Fusion Pro Nintendo Switch Controller", "PowerA Nintendo Switch Controller", "PowerA OPS Controller", "PowerA OPS Pro Controller", "PowerA Pro Ex", "PowerA PS3 Controller", "PowerA Spectra Nintendo Switch Controller", "Precision", "Pro Elite PS3 Controller", "Pro Ex Mini", "Pro Ex mini PS3 Controller", "Pro5", "PS1 Controller", "PS2 Controller", "PS3 Controller", "PS4 Controller", "PS5 Access Controller", "PS5 Controller", "PSX", "Qanba 2", "Qanba 2P", "Qanba 1008 Arcade Stick", "Qanba 4018 Arcade Stick", "Qanba Dragon Arcade Stick", "Qanba Drone Arcade Stick", "Qanba Arcade Stick", "Qanba Arcade Stick Plus", "Qanba Q4RAF Arcade Stick", "Qanba Obsidian PS3 Arcade Stick", "Qanba Obsidian PS4 Arcade Stick", "R1 Mobile Controller", "RadioShack", "Ramox FPS Controller", "Raphnet 3DO Adapter", "Raphnet Dreamcast Adapter", "Raphnet GameCube Adapter", "Raphnet GC and N64 Adapter", "Raphnet Jaguar Adapter", "Raphnet N64 Adapter", "Raphnet NES Adapter", "Raphnet PlayStation Adapter", "Raphnet Saturn", "Raphnet Saturn Adapter 2.0", "Raphnet SNES Adapter", "Raphnet Vectrex Adapter", "Raphnet Wii Classic Adapter", "Rapoo Gamepad", "Razer Huntsman V3 Pro", "Razer Hydra", "Razer Kishi", "Razer Panthera PS3 Controller", "Razer Panthera PS4 Controller", "Razer Raiju", "Razer Raiju Mobile", "Razer Raiju TE", "Razer Raiju UE", "Razer Raion PS4 Fightpad", "Razer Serval", "Retro Bit Sega Genesis Adapter", "Retro Controller", "Retro Fighters D6", "Retrode Adapter", "Retro Fighters Brawler64 Pro", "Retrolink Sega Saturn Classic Controller", "Retrolink SNES Controller", "RetroUSB N64 RetroPort", "RetroUSB RetroPad", "RetroUSB Super RetroPort", "Revenger", "Revolution Pro Controller", "Revolution Pro Controller 2", "Revolution Pro Controller 3", "Rock Candy", "Rock Candy Controller", "Rock Candy Nintendo Switch Controller", "Rock Candy PS3 Controller", "Rockfire CosmoVoyager", "Rockfire MaxFire G08XU", "Rockfire Space Ranger", "ROG Chakram", "ROG Chakram Core", "ROG Chakram X", "Rumble Force", "RX Gamepad", "Sabertooth", "Saffun Controller", "Saitek Cyborg", "Saitek Dual Analog", "Saitek P220", "Saitek P2500 Force Rumble", "Saitek P2600", "Saitek P2900", "Saitek P3200", "Saitek P480 Rumble", "Saitek P880", "Saitek P990", "Saitek PS1000 PlayStation Controller", "Saitek PS2700 PlayStation Controller", "Saitek Rumble", "Samsung EIGP20", "Sanwa 4Button", "Sanwa Easy Grip", "Sanwa Micro Grip P3", "Sanwa Micro Grip Pro", "Sanwa Online Grip", "Sanwa PlayOnline Mobile", "Sanwa PlayStation Adapter", "Sanwa Smart Grip II", "Sanwa Virtua Grip", "Satechi Controller", "Score A", "Scuf PS4 Controller", "Sega Genesis Mini 3B Controller", "Sega Mega Drive Mini 6B Controller", "Sega Multi Controller", "Sega Saturn Adapter", "Sega Saturn Controller", "SFX", "ShanWan Gamepad", "Shogun Bros Chameleon X1", "SnakeByte 4S PS4 Controller", "SNES Controller", "Sony DualShock 2", "Sony DualShock 3", "Sony PlayStation Adapter", "Sony PlayStation Classic Controller", "Sony PlayStation Controller", "Sony PlayStation Portable", "Sony PlayStation Vita", "Speedlink 6555", "Speedlink 6566", "Speedlink Competition Pro", "Speedlink Strike FX", "Speedlink Torid", "Steam Virtual Gamepad", "Steel Play Metaltech PS4 Controller", "SteelSeries", "SteelSeries Free", "SteelSeries Nimbus Cloud", "SteelSeries Stratus Duo", "SteelSeries Stratus XL", "Street Fighter Fightstick TE", "Super Famicom Controller", "Super Racer", "Szmy Power PC Gamepad", "T16000M", "TAC GEAR", "Taito Egret II Mini Control Panel", "Taito Egret II Mini Controller", "TE Kitty", "Team 5", "Techmobility X6-38V", "Technology Innovation PS2 Adapter", "Technosaurus Magic Gamepad", "Tencent Xianyou Gamepad", "TGZ Controller", "THEC64 Joystick", "THEGamepad", "Thrustmaster Dual Analog 4", "Thrustmaster Dual Trigger PlayStation Controller", "Thrustmaster eSwap Pro Controller", "Thrustmaster Firestorm Dual Power", "Thrustmaster Run N Drive PlayStation Controller", "ThundeRobot G30", "Thunderpad", "TigerGame PlayStation Adapter", "TMini", "Tomee NES Adapter", "Tomee SNES Adapter", "Tournament PS3 Controller", "Tronsmart", "Trust 850F", "Trust Gamepad", "Trust Predator GM1200", "Trust Sight Fighter", "TWCS Throttle", "Twin Shock", "TwinShock PS2 Controller", "Uniplay U6", "uRage Gamepad", "USB Controller", "USB Vibration Joystick", "V5 Game Pad", "Venom PS4 Arcade Stick", "Victrix PS4 Pro Fightstick", "vJoy Device", "Void Genesis", "Warrior Joypad JS083", "Wii U Pro", "Wildcat", "Wolverine", "Xbox 360 Controller", "Xbox 360 Fightpad", "Xbox 360 Receiver", "Xbox Adaptive Controller", "Xbox Controller", "Xbox One Controller", "Xbox Series Controller", "Xeox", "Xeox SL6556BK", "XGear", "Xiaomi Black Shark (L)", "Xiaomi Controller", "Xiaomi XMGP01YM", "XinMo Dual Arcade", "Xterminator Digital Gamepad", "Yawman Arrow", "ZDT Android Controller", "Zenaim Arcade Controller", "Zeroplus Adapter", "Zeroplus P4 Gamepad", "2 In 1 Joystick", "8Bitdo SFC30 Gamepad", "8BitDo SFC30 Arcade Stick", "8BitDo SNES30", "Anbernic Handheld", "ASUS Gamepad", "Atari VCS Classic", "Austgame GameCube Adapter", "Backbone One PlayStation Edition", "BDA MOGA XP5-X Plus", "CoreOrbits GamerPad", "Cyborg V3 Rumble Pad PlayStation Controller", "Dual Box Wii Classic Adapter", "Elecom JC-W01U", "GameSir Nova Lite", "GameSir X4A Xbox Controller", "Gamestop BB070 X360 Controller", "GameStop Gamepad", "GameStop Xbox 360 Controller", "GameWare PC Control Pad", "GuliKit KingKong2 Pro Nintendo Switch Controller", "Hori Mini Fightstick", "Hori Gem Pad 3", "Hori Real Arcade Pro for Nintendo Switch", "Hori Split Pad Fit", "Hori Switch Split Pad Pro", "Horipad FPS Plus 4", "Horipad Switch Controller", "iBuffalo Super Famicom Controller", "Logitech Controller", "Logitech Cordless RumblePad 2", "Logitech RumblePad 2", "Mad Catz PS3 Fightpad Pro", "Mad Catz PS3 Fightstick TES Plus", "Mad Catz PS4 Fightpad Pro", "Mad Catz PS4 Fightstick TES Plus", "Manba One", "Marvo GT-004", "Mayflash Adapter", "Moga Pro 2", "MOGA XP5A Plus", "Nacon Revolution X Unlimited", "NeoGeo mini PAD Controller", "Piranha Xtreme PS3 Controller", "PlayStation Adapter", "PowerA Core Plus Gamecube Controller", "PowerA Xbox One Controller", "PXN P30 Pro Mobile", "Qanba Dragon PS3 Arcade Stick", "Razer Onza TE", "Razer Wildcat", "Redgear Controller", "Redragon Saturn G807", "Rii RK707", "Saitek Cyborg Rumble Pad", "Sega Saturn", "SFC30 Arcade Stick", "SNES RetroPort", "Sony DualShock 4 Adapter", "Sony DualShock 4 V2", "SteelSeries Nimbus", "SteelSeries Nimbus Plus", "SZMY Power PC Gamepad", "Thrustmaster Dual Analog 3.2", "Tomee Retro Controller", "Tomee SNES Controller", "Twin USB Joystick", "Uberwith Controller", "Ultimate Atari Fightstick", "Wii Remote", "Wii U Pro Controller", "Xbox Elite Controller Series 2", "Xbox One Elite 2 Controller", "XiaoMi Controller", "Zeroplus P4", "8BitDo M30 Xbox Controller", "8BitDo Pro 2 Xbox Controller", "8BitDo Ultimate 3 Xbox Controller", "8BitDo Ultimate C Xbox Controller", "8BitDo Ultimate Mini Xbox Controller", "Acrux Gamepad", "Afterglow Prismatic Controller", "Afterglow Prismatic Controller 048-007-NA", "Afterglow Xbox 360 Controller", "Afterglow Xbox One Controller", "Alienware Dual Compatible Game PlayStation Controller", "Amazon Fire Controller", "Austgame Twin Pad", "BDA MOGA XP5X Plus", "Be1 GC101 Controller 1.03", "Be1 GC101 Xbox 360 Controller", "Beitong A1T2 BFM", "Betop AX1 BFM", "Bigben Interactive Gamepad", "Brook Audio Fighting Board PS3 Controller", "Brook Audio Fighting Board PS4 Controller", "Brook Universal Fighting Board", "Buffalo BSGP1601", "Clockwork Pi DevTerm", "Cosmic Byte Ares Controller", "Cyborg V3 Rumble", "EasySMX", "EasySMX ESM-9101", "Flydigi APEX 4", "Flydigi Direwolf 4", "Flydigi Vader 5 Pro", "GameForce Controller", "GameSir Cyclone 2", "GameSir G4 Pro", "GameSir G4s", "GameSir G5", "GameSir K1", "GameSir Kaleid Flux", "GameSir T4w", "Gamestop Logic3 Controller", "Gasia PlayStation Gamepad", "Gioteck VX2 PS3 Controller", "GO Advance Controller", "GO Super Gamepad", "Goodbetterbest Controller", "GPD Win 2 Controller", "GPD Win Max 2 6800U Controller", "Gravis Xterminator Force", "GS Gamepad", "GT VX2", "Hidromancer Controller", "HitBox PS3 PC Analog Mode", "HJC Gamepad", "Hori EDGE 301", "Hori Fighting Commander", "Hori Fighting Commander Octa Xbox One", "Hori Fightstick 3", "Hori VX Fightstick", "Hori Hatsune Miku 39S", "Hori Pad EX Turbo 2", "Hori Real Arcade Pro EXSE", "HuiJia GameCube Adapter", "Hyperkin Competitor", "Hyperkin X91", "icedragon.io STAC Dance Pad", "icedragon.io STAC2 Dance Pad", "iCode Retro Adapter", "idroidcon Controller", "Impact", "IMS PCU0", "InterAct GoPad", "InterAct HammerHead FX", "Ipega PG 9069", "Ipega PG 9099", "Ipega PG9099", "Ipega PG9118", "Jess Tech Colour Rumble Pad", "Jess Tech Dual Analog Rumble", "Jess Tech GGE909 PC Recoil", "Jess Technology Controller", "LeadJoy Xeno Plus", "Logic3 Afterglow Xbox Series Controller", "Logic3 Controller", "Logic3 Gamepad", "Logitech Chillstream", "Mad Catz Alpha PS4 Fightstick", "Mad Catz Fightpad", "Mad Catz Fightpad SFxT", "Mad Catz Arcade Stick", "Mad Catz PS3 Fightstick", "Mad Catz PS4 Fightstick", "Mad Catz Xbox 360 Controller", "Manta DualShock 2", "Mayflash Magic S Pro", "Mega World Logic 3 Controller", "Microntek Joystick", "Microsoft Xbox 360 Controller", "Microsoft Xbox Controller", "Microsoft Xbox One Controller", "Microsoft Xbox One Elite", "Microsoft Xbox One Elite 2", "Microsoft Xbox Series Controller", "Miroof Virtual Gamepad", "Mocute 053X", "Mocute 053X M59", "Mocute 054X", "MOGA XP5X Plus", "MP8866 Super Dual Box", "MSI GC20 V2", "Nacon Asymmetric PS4 Controller", "Nacon GC100", "Nacon MGX Pro", "Natec Genesis P44", "NeoGeo PS3 Controller", "Nintendo 3DS", "Nintendo GameCube Adapter", "Nintendo Switch Combined Joy-Cons", "Nintendo Switch Controller", "Nintendo Wii Remote", "Nintendo Wii U Pro Controller", "Nokia GC 5000", "NSO Sega Genesis Controller", "Nyko CORE", "ODROID Go 2", "PDP Afterglow Xbox One Controller", "PDP Battlefield One", "PDP Black Camo Xbox Series Controller", "PDP EA Sports Controller", "PDP Fightpad Pro Gamecube Controller", "PDP Kingdom Hearts Controller", "PDP PS3 Controller", "PDP PS3 Rock Candy Controller", "PDP Raven Black Xbox One Controller", "PDP Xbox 360 Versus Fighting", "PDP Xbox Atomic", "PDP Xbox One Controller", "PDP Xbox Series Controller", "PDP Xbox Series Kinetic Controller", "PowerA", "PowerA 1428124-01", "PowerA Advantage Xbox Series Controller", "PowerA Fusion Pro 2 Controller", "PowerA Mini Pro Ex", "PowerA Xbox One Mini Controller", "PowerA Xbox One Spectra Infinity", "PowerA Xbox Series Controller", "Precision Controller", "PS SS N64 Adapter", "Qanba Dragon PS4 Arcade Stick", "Qanba Drone 2 PS4 Arcade Stick", "Qanba Drone 2 PS5 Arcade Stick", "Qanba Drone PS4 Arcade Stick", "Raphnet 4nes4snes", "Raphnet Dual NES Adapter", "Raphnet Wii Classic Adapter V3", "Razer Onza Classic Edition", "Razer Panthera PS4 Evo Arcade Stick", "Razer Raiju Tournament Edition", "Razer Sabertooth", "Razer Wolverine PS5 Controller", "Razer Wolverine Ultimate Xbox Controller", "Razer Wolverine V2 Xbox Controller", "Retro Bit Legacy16", "Retro Fighters S4 Pro Xbox Series Controller", "RetroGame Joypad", "Retronic Adapter", "RetroPad", "RetroStone 2 Controller", "Rock Candy Xbox 360 Controller", "Rock Candy Xbox One Controller", "Rockfire PlayStation Bridge", "Saitek Cyborg PlayStation Controller", "Saitek P150", "Saitek P3200 Rumble", "Saitek P380", "Saitek P990 Dual Analog", "Saitek PS2700 Rumble", "Savior", "Scuf Envision", "SL6566", "SmartJoy PlayStation Adapter", "Snakebyte Xbox Series Controller", "Sony DualShock 4", "SpeedLink Xeox Pro Analog", "Street Fighter IV Fightstick TE", "Suncom SFX Plus", "Super Joy Box 5 Pro", "Super RetroPort", "SZMY Power 3 Turbo", "SZMY Power DS4 Controller", "SZMY Power Gamepad", "SZMY Power PS3 Controller", "Technology Innovation PlayStation Adapter", "Thrustmaster Dual Trigger", "Thrustmaster FGT Rumble", "Thrustmaster Firestorm Digital 2", "Thrustmaster Firestorm Dual Analog 2", "Thrustmaster GP XID", "Thrustmaster GPX", "Thrustmaster T Mini", "Thrustmaster Vibrating Gamepad", "Toodles 2008 Chimp PC PS3 Controller", "Torid", "TRBot Virtual Joypad", "Turtle Beach ReactR", "Turtle Beach Recon", "Turtle Beach Rematch Nintendo Switch Controller", "Twin PlayStation Adapter", "Unico MVS Mini Pad", "USB Gamepad", "Valve Steam Controller", "Valve Steam Deck", "Victrix Pro PS4 Fightstick", "Vivo GP2031", "VR Box Controller", "VX Gaming Command Series", "Xbox One Elite", "Xbox One Elite Series 2", "XEOX SL6556 BK", "XInput Adapter", "Zeroplus PS4 Controller", "ZhiXu GuliKit D", "8BitDo Arcade Stick", "8BitDo Lite", "8BitDo SN30 PP", "AYN Odin", "Evo VR", "Google Nexus", "GPD XD Plus", "Hori Battle", "Horipad Switch Pro Controller", "iBuffalo SNES Controller", "Jess Tech Dual Analog Pad", "JYS Aapter", "Logitech G Cloud", "Luna Controller", "Magic NS", "Mega Drive", "Microsoft SideWinder Pro", "Nintendo Switch Joy-Con", "PDP Rock Candy PS3 Controller", "Pokken", "Qanba 4RAF", "Razer Junglecat", "Retro Bit Saturn Controller", "Retro Bit SNES Controller", "Retroid Pocket", "Retroid Pocket 2", "Retrolink", "RetroUSB SNES RetroPort", "Rock Candy Switch Controller", "Saturn", "SG H510", "SN30 PP", "SNES", "SNES Adapter", "Sony PSP", "Sony Vita", "Twin Joystick", "Wii Classic Adapter", "*", "8Bitdo SN30 Pro", "8BitDo SN30 Pro+", "MFi Extended Gamepad", "MFi Gamepad", "Nintendo Switch Joy-Con (L/R)", "PlayStation VR2 Sense Controller (L)", "PlayStation VR2 Sense Controller (R)", "Remote", "Xbox Elite Controller"];
var SDL_DB_MAPS = ["a:b2,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a3,righty:a2,start:b8,x:b3,y:b0", "leftx:a0,lefty:a1,rightx:a5,righty:a2", "a:b1,b:b3,back:b4,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,leftshoulder:b6,leftstick:b14,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b15,righttrigger:b9,rightx:a3,righty:a4,start:b5,x:b0,y:b2", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a3,righty:a4,start:b11", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a2,rightx:a3,righty:a5,start:b11", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a5,start:b11,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b10,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a5,start:b11,x:b4,y:b3", "a:b0,b:b3,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b9,paddle2:b8,rightshoulder:b10,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b1,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a3,righty:a5,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a2,rightshoulder:b6,righttrigger:b7,rightx:a3,righty:a5,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b8,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:+a2,dpleft:-a0,dpright:+a0,dpup:-a2,guide:b2,leftshoulder:b8,lefttrigger:b9,rightshoulder:b6,righttrigger:b7,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a1,start:b6", "+rightx:b9,+righty:b3,-rightx:b4,-righty:b8,a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b7,start:b11", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a3,righty:a4,start:b11", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b6,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,rightshoulder:b5,start:b7,x:b3,y:b0", "a:b1,b:b0,back:b10,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a2,rightshoulder:b7,righttrigger:b9,rightx:a3,righty:a5,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b2,paddle2:b5,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b17,paddle2:b16,paddle3:b2,paddle4:b5,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,lefttrigger:b9,leftx:a0,lefty:a2,rightshoulder:b6,righttrigger:b7,rightx:a3,righty:a5,start:b10,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a2,rightshoulder:b7,rightx:a3,righty:a5,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a5,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,misc1:b26,paddle1:b24,paddle2:b25,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b2,paddle2:b5,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b26,paddle1:b23,paddle2:b19,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b17,paddle2:b16,paddle3:b2,paddle4:b5,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b5,paddle2:b2,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:+a2,dpleft:-a0,dpright:+a0,dpup:-a2,leftshoulder:b6,rightshoulder:b7,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a3,rightx:a2,righty:a5,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a2,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b11,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b9,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b7,x:b2,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b11,leftshoulder:b5,leftstick:b8,leftx:a0,lefty:a1,misc1:b9,rightshoulder:b4,rightstick:b7,rightx:a3,righty:a4,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a5,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,misc1:b15,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b3,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,start:b2", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b3,x:b4,y:b4", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b9,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,rightshoulder:b4,righttrigger:b5,start:b9,x:b3,y:b0", "a:b2,b:b1,back:b8,leftx:a3,lefty:a4,rightshoulder:b4,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,leftx:a0,lefty:a1", "a:b0,b:b1,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,start:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,rightx:a3,righty:a4,start:b9,x:b2,y:b3", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b13,lefttrigger:b14,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b4,b:b5,back:b14,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b16,leftshoulder:b10,leftstick:b17,lefttrigger:b12,leftx:a0,lefty:a1,rightshoulder:b11,rightstick:b18,righttrigger:b13,rightx:a3,righty:a4,start:b15,x:b7,y:b8", "a:b6,b:b7,back:b2,leftshoulder:b0,leftx:a0,lefty:a1,rightshoulder:b1,start:b3,x:b4,y:b5", "a:b0,b:b1,back:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b11,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b5,righttrigger:b9,rightx:a3,righty:a4,start:b15,x:b3,y:b4", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a5,righty:a2,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b12,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b10,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a4,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,rightx:a2,righty:a5,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a5,rightx:a5,righty:a2,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b2,back:b13,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,start:b11,x:b3,y:b4", "a:b5,b:b3,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b9,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b13,x:b4,y:b2", "a:b3,b:b4,back:b7,leftshoulder:b2,leftx:a0,lefty:a1,rightshoulder:b5,start:b6,x:b0,y:b1", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b2,leftx:a0,lefty:a1,start:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:a4,rightx:a2,righty:a3~,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a2,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:+a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:-a3,rightx:a2,righty:a4,start:b9,x:b0,y:b3", "a:b7,b:b6,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b0,leftstick:b8,lefttrigger:b1,leftx:a0,lefty:a1,rightshoulder:b2,rightstick:b9,righttrigger:b3,rightx:a2,righty:a3,start:b12,x:b4,y:b5", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b2,b:b1,back:b9,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a2,righty:a3,start:b8,x:b3,y:b0", "a:b8,b:b9,back:b4,dpdown:b1,dpleft:b2,dpright:b3,dpup:b0,leftshoulder:b13,leftstick:b6,lefttrigger:b14,leftx:a0,lefty:a1,rightshoulder:b12,rightstick:b7,righttrigger:b15,start:b5,x:b10,y:b11", "a:b0,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b1,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b9,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b10,righttrigger:b5,rightx:a3,righty:a2,start:b11,x:b3,y:b0", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a4,start:b9,x:b0,y:b1", "a:b2,b:b3,back:b17,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,leftstick:b14,lefttrigger:b12,leftx:a0,lefty:a1,rightshoulder:b11,rightstick:b15,righttrigger:b13,rightx:a3,righty:a4,start:b20,x:b0,y:b1", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b1", "a:b0,b:b1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b5,start:b8,x:b3,y:b4", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b7,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b5,start:b8,x:b3,y:b4", "a:b1,b:b2,back:b3,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,start:b0,x:b4,y:b5", "a:b2,b:b3,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3,start:b11,x:b0,y:b1", "a:b2,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a2,righty:a3,start:b8,x:b3,y:b0", "a:b2,b:b3,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3,start:b11,x:b0,y:b1", "a:b2,b:b3,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a3,righty:a2,start:b11,x:b0,y:b1", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b1", "a:b1,b:b2,back:b9,dpdown:+a3,dpleft:-a5,dpright:+a5,dpup:-a3,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a4,righty:a2,start:b8,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a3,righty:a2,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a2,righty:a3,start:b8,x:b2,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b4,leftx:a1,lefty:a0,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,leftstick:b13,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b9,rightstick:b14,righttrigger:b7,rightx:a3,righty:a4,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b6,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b11,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b8,rightshoulder:b5,righttrigger:b9,start:b7,x:b2,y:b3", "a:b9,b:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b0,leftstick:b10,lefttrigger:b1,leftx:a0,lefty:a1,rightshoulder:b2,rightstick:b11,righttrigger:b3,start:b12,x:b8,y:b4", "a:b2,b:b4,back:b10,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b8,righttrigger:b9,start:b11,x:b3,y:b5", "a:b0,b:b2,leftshoulder:b4,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,x:b1,y:b3", "a:b27,b:b26,back:b19,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,leftshoulder:b23,leftstick:b17,lefttrigger:b21,leftx:a0,lefty:a1,rightshoulder:b22,rightstick:b16,righttrigger:b20,rightx:a3,righty:a4,start:b18,x:b25,y:b24", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b12,lefttrigger:b8,leftx:a0,lefty:a1,misc1:b14,paddle1:b4,paddle2:b5,paddle3:b16,paddle4:b17,rightshoulder:b7,rightstick:b13,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b12,lefttrigger:b8,leftx:a0,lefty:a1,misc1:b2,paddle1:b16,paddle2:b17,paddle3:b14,paddle4:b15,rightshoulder:b7,rightstick:b13,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b11,b:b10,back:b3,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b7,leftstick:b1,lefttrigger:b5,leftx:a0,lefty:a1,misc1:b15,misc2:b21,misc3:b20,paddle1:b19,paddle2:b18,paddle3:b16,paddle4:b17,rightshoulder:b6,rightstick:b0,righttrigger:b4,rightx:a3,righty:a4,start:b2,x:b9,y:b8", "a:b1,b:b0,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,lefttrigger:a4,leftx:a0,lefty:a1,righttrigger:a5,rightx:a2,righty:a3,start:b7,x:b2,y:b3", "a:b2,b:b3,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b1,y:b0", "a:b0,b:b2,dpdown:b10,dpleft:b8,dpright:b9,dpup:b11,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:a3,rightx:a5,righty:a2,start:b7,x:b1,y:b3", "a:b1,b:b0,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b16,b:b19,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,misc2:b20,misc3:b21,misc4:b22,misc5:b23,paddle1:b25,paddle2:b24,paddle3:b27,paddle4:b26,rightshoulder:b7,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b17,y:b18", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b11,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,rightx:a2,righty:a5,start:b11,x:b3,y:b4", "a:b3,b:b0,dpdown:b10,dpleft:b9,dpright:b8,dpup:b11,leftshoulder:b4,rightshoulder:b5,start:b7,x:b1,y:b2", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b11,righttrigger:b5,rightx:a3,righty:a2,start:b9,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b6,lefttrigger:b12,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:b11,rightx:a3,righty:a4,start:b9,x:b2,y:b3", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b1,b:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,rightshoulder:b5,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a3,dpup:-a4,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b9,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b10,righttrigger:b5,rightx:a5,righty:a2,start:b11,x:b3,y:b0", "a:b0,b:b2,back:b17,dpdown:b5,dpleft:b6,dpright:b7,dpup:b4,guide:b18,leftshoulder:b10,leftstick:b8,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b19,misc2:b24,paddle1:b13,paddle2:b12,rightshoulder:b11,rightstick:b9,righttrigger:a4,rightx:a2,righty:a5,start:b16,x:b1,y:b3", "a:b1,b:b0,back:b17,dpdown:b5,dpleft:b6,dpright:b7,dpup:b4,guide:b18,leftshoulder:b10,leftstick:b8,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b19,paddle1:b13,paddle2:b12,rightshoulder:b11,rightstick:b9,righttrigger:a4,rightx:a2,righty:a5,start:b16,x:b3,y:b2", "a:b2,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b3,y:b0", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b5,lefttrigger:b4,rightshoulder:b7,righttrigger:b6,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b9,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:a4,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:-a2,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b8,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b0,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,rightx:a3,righty:a4,start:b7,x:b3,y:b2", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b13,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,start:b9", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,rightshoulder:b5,rightstick:b11,righttrigger:b7,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b10,leftstick:b4,lefttrigger:b11,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b6,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b11,rightx:a2,righty:a5,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,misc2:b14,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,misc2:b2,paddle1:b5,paddle2:b15,paddle3:b18,paddle4:b19,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "+rightx:b11,+righty:b13,-rightx:b8,-righty:b12,a:b1,b:b0,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b14,leftx:a0,lefty:a1,rightshoulder:b5,start:b9", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a2,righty:a3,start:b9", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b7,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a5,righty:a2,start:b9", "a:b3,b:b7,back:b5,dpdown:+a4,dpleft:-a0,dpright:+a0,dpup:-a4,leftshoulder:b0,rightshoulder:b1,start:b4,x:b2,y:b6", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,rightshoulder:b5,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b4,leftshoulder:b2,leftx:a0,lefty:a1,rightshoulder:b3,start:b5", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:-a2,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:+a5,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,rightstick:b11,righttrigger:b3,rightx:a2,righty:a5,start:b8,x:b4,y:b5", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a5,start:b11,x:b4,y:b6", "dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b1,leftstick:b4,lefttrigger:b3,leftx:a0,lefty:a1,rightshoulder:b0,righttrigger:b2", "a:b2,b:b3,back:b8,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b1", "a:b0,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b5,righttrigger:b2,start:b9,x:b3,y:b4", "a:b3,b:b4,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b5,x:b0,y:b1", "a:b3,b:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b2,lefttrigger:b8,rightshoulder:b7,rightstick:b5,righttrigger:b9,start:b10,x:b0,y:b1", "a:b3,b:b4,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a5,start:b11,x:b0,y:b1", "a:b4,b:b5,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a5,start:b11,x:b1,y:b2", "a:b3,b:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b5,x:b0,y:b1", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b8,leftstick:b13,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b9,rightstick:b14,righttrigger:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "+righty:+a5,-righty:-a4,a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b9,leftshoulder:b5,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b6,start:b8,x:b3,y:b0", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a2,lefty:a3,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a0,righty:a1,start:b9,x:b0,y:b1", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a2,start:b15,x:b3,y:b0", "a:b1,b:b4,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b0,y:b3", "a:b4,b:b5,back:b8,leftshoulder:b2,lefttrigger:b3,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,start:b9,x:b0,y:b1", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a3,righty:a2,start:b9,x:b3,y:b0", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b8,x:b3,y:b4", "a:b0,b:b1,back:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b8,lefttrigger:a5~,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b5,righttrigger:a2~,start:b8,x:b3,y:b4", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b9,leftstick:b5,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b2,righttrigger:b7,rightx:a3,righty:a4,x:b4", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,rightx:a3,righty:a4,x:b3,y:b4", "+rightx:b8,+righty:b6,-rightx:b7,-righty:b5,a:b0,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b3,lefttrigger:b2,leftx:a0,lefty:a1,rightshoulder:b4,start:b9,x:b1", "a:b1,b:b2,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b33,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a4,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b5,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b4,righttrigger:b6,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b7,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b4,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b5,leftstick:b10,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b11,righttrigger:b7,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a4,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b8,x:b3,y:b0", "a:b1,b:b2,back:b8,leftshoulder:b0,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b3,righttrigger:b7,start:b9,x:b5,y:b6", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b0,y:b3", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b0,y:b3", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a2,righty:a5,start:b9", "a:b2,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a2,righty:a5,start:b9", "a:b1,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b9,leftx:a0,lefty:a1,righttrigger:b7,rightx:a3,righty:a2,start:b8", "a:b1,b:b2,back:b8,dpdown:h0.8,dpleft:h0.2,dpright:h0.1,dpup:h0.4,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a3~,righty:a2,start:b9,x:b0,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,lefttrigger:b7,rightshoulder:b6,righttrigger:b2,start:b9,x:b3,y:b4", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:a4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:a5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b11,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b1", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,rightshoulder:b2,start:b9,x:b3,y:b4", "a:b0,b:b1,back:b7,dpdown:b14,dpleft:b15,dpright:b13,dpup:b2,rightshoulder:b6,righttrigger:b2,start:b9,x:b3,y:b4", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,righttrigger:b2,start:b3", "a:b3,b:b2,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,rightshoulder:b7,rightx:a0,righty:a1~,start:b5,x:b1,y:b0", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b8,x:b3,y:b4", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b5,start:b8,x:b3,y:b4", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,lefttrigger:b4,righttrigger:b5,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a1,start:b5,x:b2,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a6,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,misc1:b15,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b3,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b11,leftstick:b7,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b6,righttrigger:b4,rightx:a3,righty:a4,start:b8,x:b1,y:b0", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,rightx:a2,righty:a5,start:b7,x:b2,y:b3", "a:b0,b:b2,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,leftstick:b6,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b9,rightstick:b7,righttrigger:b11,rightx:a2,righty:a3,start:b5,x:b1,y:b3", "+rightx:b2,+righty:b1,-rightx:b4,-righty:b5,a:b0,b:b3,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,leftshoulder:b6,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b7,start:b8", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a5,righty:a2,start:b9,x:b3,y:b0", "a:a2,b:b13,dpdown:b6,dpleft:b7,dpright:b5,dpup:b4,lefttrigger:a4,leftx:a1,righttrigger:b11,start:b3,x:a3,y:b12", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,start:b9,x:b3,y:b2", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,start:b11", "a:b1,b:b0,back:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,start:b3", "a:b0,b:b1,back:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,start:b3", "a:b2,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,rightshoulder:b5,righttrigger:b6,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b10,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a4,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b14,dpdown:b8,dpleft:b10,dpright:b9,dpup:b11,guide:b16,leftshoulder:b12,leftstick:b15,lefttrigger:b13,leftx:a0,lefty:a1~,misc1:b17,misc2:b20,paddle1:b18,paddle2:b19,rightshoulder:b4,rightstick:b7,righttrigger:b5,rightx:a2,righty:a3~,start:b6,x:b2,y:b3", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b0,b:b1,back:b13,leftshoulder:b4,leftstick:b10,rightshoulder:b5,start:b8,x:b2,y:b3", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b0,b:b1,back:b12,leftshoulder:b4,leftstick:b11,rightshoulder:b5,start:b9,x:b2,y:b3", "a:b1,b:b3,dpdown:b8,dpleft:b10,dpright:b9,dpup:b11,guide:b16,leftshoulder:b13,lefttrigger:b12,leftx:a0,lefty:a1~,rightshoulder:b5,righttrigger:b4,rightx:a2,righty:a3~,start:b6,x:b0,y:b2", "+rightx:b8,+righty:b2,-rightx:b3,-righty:b7,a:b1,b:b0,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,rightshoulder:b5,righttrigger:b10,start:b9", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b15,start:b9,x:b2,y:b3", "a:b11,b:b10,back:b13,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b7,leftstick:b5,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b4,righttrigger:a5,rightx:a3,righty:a6,start:b3,x:b9,y:b8", "a:b9,b:b8,back:b11,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,leftstick:b3,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b2,righttrigger:a4,rightx:a2,righty:a5,start:b0,x:b7,y:b6", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:-a2,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b11,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b2,y:b3", "a:b15,b:b14,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b5,leftshoulder:b11,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b13,y:b12", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a3,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b6,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:-a2,leftx:a0,lefty:a1,righttrigger:-a5,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b3,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,guide:b14,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,x:b1,y:b2", "a:b1,b:b2,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b5,lefttrigger:b7,rightshoulder:b4,righttrigger:b6,start:b9,x:b0,y:b3", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b0,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b5,righttrigger:b2,start:b8,x:b4,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,misc2:b16,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,leftstick:b8,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b9,righttrigger:b11,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b1,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a4,righty:a2,start:b9,x:b3,y:b0", "a:b2,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b6,rightx:a2,righty:a3,start:b8,x:b3,y:b0", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b2,b:b1,back:b9,dpdown:h0.8,dpleft:h0.4,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a2,righty:a3,start:b8,x:b0,y:b3", "a:b2,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b10,lefttrigger:a3~,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:a4~,rightx:a2,righty:a5,start:b8,x:b3,y:b0", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b9,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b0", "a:b14,b:b13,back:b0,dpdown:b6,dpleft:b7,dpright:b5,dpup:b4,guide:b16,leftshoulder:b10,leftstick:b1,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b11,rightstick:b2,righttrigger:b9,rightx:a2,righty:a3,start:b3,x:b15,y:b12", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a5,righty:a2,start:b9,x:b3,y:b2", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b14,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3,start:b11,x:b2,y:b3", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,start:b10,x:b0,y:b3", "a:b1,b:b2,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b8,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:a3,rightshoulder:b5,righttrigger:a4,start:b9,x:b0,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,rightshoulder:b5,start:b9,x:b2,y:b3", "a:b5,b:b6,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b0,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b3,righttrigger:b7,start:b9,x:b1,y:b2", "a:b1,b:b2,back:b13,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b3,b:b1,back:b7,leftx:a0,lefty:a1,start:b6,x:b4,y:b0", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b2,start:b3", "a:b2,b:b1,dpdown:b5,dpleft:b6,dpright:b7,dpup:b4,lefttrigger:a2,leftx:a0,righttrigger:a3,righty:a1,start:b3,x:b10,y:b9", "a:b1,b:b0,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,lefttrigger:+a5,leftx:a0,lefty:a1,righttrigger:+a2,start:b3,x:b5,y:b4", "a:b0,b:b7,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b5,rightx:a3,righty:a4,start:b3,x:b1,y:b8", "a:b0,b:b7,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,lefttrigger:+a5,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:+a2,rightx:a3,righty:a4,start:b3,x:b1,y:b8", "a:b2,b:b1,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b0,righttrigger:b10,start:b3,x:b11,y:b12", "+rightx:b9,+righty:b7,-rightx:b8,-righty:b6,a:b0,b:b1,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,leftshoulder:b4,lefttrigger:b2,leftx:a0,lefty:a1,rightshoulder:b5,start:b3", "a:b7,b:b6,back:b5,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a1,start:b4", "a:b1,b:b2,back:b5,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,leftshoulder:b6,leftstick:b10,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b9,rightx:a3,righty:a4,start:b4,x:b0,y:b3", "a:b0,b:b1,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b8,x:b3,y:b4", "a:b1,b:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b4,rightshoulder:b7,righttrigger:b5,start:b9,x:b0,y:b3", "a:b0,b:b4,back:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b3,x:b1,y:b5", "a:b1,b:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b3,x:b0,y:b5", "a:b1,b:b4,back:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b3,x:b0,y:b5", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a1,lefty:a2,x:b2,y:b3", "a:b1,b:b4,back:b2,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,guide:b10,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a3,righty:a4,start:b3,x:b0,y:b5", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b6,dpdown:b14,dpleft:b12,dpright:b13,dpup:b11,guide:b10,leftshoulder:b4,leftstick:b8,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:-a2,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a2,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b6,b:b7,back:b16,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b18,leftshoulder:b12,leftstick:b19,lefttrigger:b14,leftx:a0,lefty:a1,rightshoulder:b13,rightstick:b20,righttrigger:b15,rightx:a3,righty:a4,start:b17,x:b9,y:b10", "+lefty:+a2,-lefty:-a1,a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b8,leftx:a0,rightshoulder:b5,rightstick:b9,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,lefttrigger:b7,rightshoulder:b5,righttrigger:b2,start:b6,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,leftshoulder:b6,lefttrigger:b7,rightshoulder:b4,righttrigger:b5,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,lefttrigger:b5,rightshoulder:b8,righttrigger:b9,start:b7,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b10,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b1,b:b2,back:b8,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b0,b:b4,back:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b3,x:b1,y:b5", "+rightx:b10,+righty:b3,-rightx:b0,-righty:b11,a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,start:b9", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b5,lefttrigger:b6,rightshoulder:b2,righttrigger:b7,start:b8,x:b3,y:b4", "a:b2,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,rightshoulder:b5,start:b9,x:b3,y:b0", "+rightx:b8,+righty:b10,-rightx:b9,-righty:b11,a:b7,b:b6,dpdown:b2,dpleft:b1,dpright:b0,dpup:b3,leftshoulder:b13,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b12,start:b4", "a:b1,b:b5,back:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b3,x:b0,y:b4", "a:b0,b:b1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,righttrigger:b3,x:b4,y:b5", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b10,leftshoulder:b6,lefttrigger:b7,misc1:b11,rightshoulder:b5,righttrigger:b2,start:b9,x:b3,y:b4", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,x:b2,y:b3", "a:b0,b:b1,back:b5,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b9,righttrigger:b8,start:b2,x:b3,y:b4", "a:b1,b:b0,leftx:a0,lefty:a1,x:b2,y:b3", "a:b0,b:b4,back:b11,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b3,rightshoulder:b6,start:b9,x:b2,y:b1", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b1,y:b0", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a4,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a4,start:b9,x:b0,y:b3", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b1", "a:b2,b:b3,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b4,righttrigger:b5,x:b0,y:b1", "a:b2,b:b3,back:b11,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3,start:b10,x:b0,y:b1", "a:b1,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a3,righty:a2,start:b8,x:b0,y:b3", "a:b1,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a5,righty:a2,start:b8,x:b0,y:b3", "a:b1,b:b2,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b3", "a:b2,b:b3,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b8,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b9,righttrigger:b5,rightx:a3,righty:a2,x:b0,y:b1", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b3", "a:b2,b:b3,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b1", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,x:b2,y:b3", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,x:b3,y:b2", "a:b0,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a1,righty:a2,start:b9,x:b1,y:b3", "a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b8,rightstick:b11,righttrigger:b9,rightx:a3,righty:a2,start:b14,x:b3,y:b4", "a:b0,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,x:b1,y:b3", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b2,b:b3,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,x:b0,y:b1", "a:b2,b:b1,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,righttrigger:b5,start:b9", "a:b2,b:b1,back:b8,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,leftshoulder:b6,lefttrigger:b7,rightshoulder:b4,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:a2,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b8,x:b3,y:b4", "a:b1,b:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,rightshoulder:b7,righttrigger:b3,start:b0,x:b5,y:b6", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b9,x:b3,y:b4", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b5,righttrigger:b2,start:b8,x:b3,y:b4", "a:b0,b:b2,back:b7,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b9,righttrigger:b5,start:b8,x:b1,y:b3", "+lefty:+a2,-lefty:-a1,a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,rightshoulder:b7,rightstick:b14,righttrigger:b9,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,rightx:a2,righty:a3,start:b8,x:b3,y:b0", "a:b0,b:b1,back:b6,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,rightshoulder:b5,start:b7,x:b2,y:b3", "a:b4,b:b0,back:b2,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b3,x:b5,y:b1", "a:b2,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b6,leftstick:b9,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b10,righttrigger:b5,rightx:a2,righty:a3,start:b11,x:b3,y:b0", "a:b0,b:b1,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a2,righty:a5,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b4,rightshoulder:b7,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:b13,dpleft:b15,dpright:b14,dpup:b12,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a3,righty:a4,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:-a4,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a4,rightx:a3,righty:a2,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftstick:b13,lefttrigger:b6,leftx:a0,lefty:a1,rightstick:b14,righttrigger:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b5,paddle2:b2,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b18,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,guide:b19,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b11,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b33,rightshoulder:b5,start:b7,x:b2,y:b3", "a:b2,b:b3,back:b8,leftshoulder:b5,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b4,righttrigger:b7,x:b0,y:b1", "a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b11,leftshoulder:b4,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,start:b10,x:b2,y:b3", "a:b4,b:b2,back:b6,guide:b9,leftx:a0,lefty:a1,rightshoulder:b0,righttrigger:b1,start:b7,x:b8,y:b3", "a:b4,b:b2,back:b6,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b9,rightshoulder:b0,righttrigger:b1,start:b7,x:b8,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b3,y:b2", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b9,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:+a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,righty:a4,x:b3,y:b4", "a:b0,b:b1,back:b6,leftshoulder:b4,leftx:a0,lefty:a4,rightshoulder:b5,start:b7,x:b2,y:b3", "a:b2,b:b1,back:b6,leftx:a0,lefty:a1,start:b7,x:b3,y:b0", "a:b0,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b11,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b12,righttrigger:b7,rightx:a2,righty:a3,start:b10,x:b1,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:-a3,leftx:a0,lefty:a1,paddle1:b6,paddle2:b7,rightshoulder:b5,rightstick:b11,righttrigger:-a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a3~,leftx:a0,lefty:a1,paddle1:b7,paddle2:b6,rightshoulder:b5,rightstick:b11,righttrigger:a4~,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b1,b:b0,back:b2,dpdown:+a4,dpleft:-a0,dpright:+a0,dpup:-a4,start:b3", "a:b0,b:b1,back:b6,dpdown:+a4,dpleft:-a0,dpright:+a0,dpup:-a4,leftshoulder:b4,rightshoulder:b5,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b5,righttrigger:b2,x:b3,y:b4", "a:b0,b:b1,back:b5,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,start:b2,x:b3,y:b4", "dpdown:b8,dpleft:b9,dpright:b7,dpup:b6,leftstick:b5,lefttrigger:-a5,leftx:a0,lefty:a1,righttrigger:+a5", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b9,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b10,righttrigger:b5,rightx:a3,righty:a4,start:b11,x:b3,y:b0", "a:b1,b:b4,back:b10,leftshoulder:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b9,righttrigger:b7,rightx:a2,righty:a5,start:b11,x:b0,y:b3", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a5,righty:a2,start:b9,x:b0,y:b1", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,touchpad:b13,x:b0,y:b3", "a:b0,b:b1,back:b15,dpdown:b6,dpleft:b7,dpright:b8,dpup:b5,guide:b16,leftshoulder:b9,leftstick:b13,lefttrigger:b11,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b14,righttrigger:b12,rightx:a3,righty:a4,start:b4,x:b2,y:b3", "a:b0,b:b1,back:b16,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,leftshoulder:b2,leftstick:b9,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b18,misc2:b21,misc3:b20,paddle1:b22,paddle2:b15,paddle3:b23,paddle4:b17,rightshoulder:b5,rightstick:b10,righttrigger:a4,rightx:a2,righty:a5,start:b19,x:b3,y:b4", "a:b0,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b16,dpup:b13,leftshoulder:b6,leftstick:b11,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b12,righttrigger:b5,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b10,rightshoulder:b5,righttrigger:b11,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b7,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b11,rightx:a2,righty:a5,start:b8,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b11,rightx:a7,righty:a5,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a2,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b11,rightx:a2,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:a2~,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a5~,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b13,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,leftshoulder:b5,leftstick:b14,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b15,righttrigger:b7,rightx:a2,righty:a5,start:b12,x:b2,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,leftstick:b8,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b9,righttrigger:b7,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b10,leftstick:b8,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b11,rightstick:b9,righttrigger:b4,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a5,righty:a2,start:b9,x:b3,y:b0", "back:b0,dpdown:b11,dpleft:b9,dpright:b10,dpup:b8,leftshoulder:b5,lefttrigger:b7,leftx:a0,lefty:a1", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b20,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a7,rightx:a2,righty:a5,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "+lefty:+a2,+righty:+a5,-lefty:-a1,-righty:-a4,a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:-a4,lefttrigger:+a4,leftx:a0,lefty:a1,paddle1:b7,paddle2:b6,rightshoulder:b5,rightstick:b9,righttrigger:b2,rightx:a3,righty:a5,start:b8,x:b3,y:b4", "+rightx:h0.2,+righty:h0.4,-rightx:h0.8,-righty:h0.1,a:b4,b:b5,back:b6,dpdown:b15,dpleft:b14,dpright:b16,dpup:b13,leftshoulder:b10,leftstick:b0,lefttrigger:-a4,leftx:a0,lefty:a1,paddle1:b11,paddle2:b12,rightshoulder:b8,rightstick:b9,righttrigger:+a4,start:b3,x:b1,y:b2", "a:b2,b:b1,back:b11,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b9,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b0,righttrigger:b5,rightx:a3,righty:a2,start:b8,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a1,rightx:a2,righty:a3,start:b11", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a5,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b2,b:b1,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,guide:b9,leftshoulder:b6,lefttrigger:b5,rightshoulder:b4,righttrigger:b7,start:b8,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b8,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b2,leftshoulder:b6,lefttrigger:a5,rightshoulder:b7,righttrigger:a4,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a5,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b0,b:b1,back:b10,leftshoulder:b6,rightshoulder:b7,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,rightshoulder:b7,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b17,paddle2:b16,paddle3:b2,paddle4:b5,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a2,righty:a3,start:b10,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b26,paddle1:b24,paddle2:b25,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b2,paddle2:b5,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b5,paddle2:b2,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2,righty:a31,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b11,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b9,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a4,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b15,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b14,leftshoulder:b6,leftstick:b15,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b42,paddle1:b9,paddle2:b11,rightshoulder:b7,rightstick:b16,righttrigger:a4,rightx:a2,righty:a3,start:b13,x:b3,y:b4", "a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b14,leftshoulder:b6,leftstick:b15,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b23,rightshoulder:b7,rightstick:b16,righttrigger:a4,rightx:a2,righty:a3,start:b13,x:b3,y:b4", "a:b0,b:b1,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b3,start:b2", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b6,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a4,rightx:a2,righty:a3,start:b8,x:b2,y:b3", "a:b0,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:+a4,leftx:a0,lefty:a1,misc3:b5,misc4:b6,rightshoulder:b4,righttrigger:-a4,rightx:a2,righty:a3,start:b7,x:b1,y:b3", "a:b0,b:b1,back:b16,dpdown:b11,dpleft:b13,dpright:b12,dpup:b10,guide:b17,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1~,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3~,start:b15,x:b2,y:b3", "a:b0,b:b1,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b14,leftshoulder:b6,leftstick:b15,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b16,righttrigger:a4,rightx:a2,righty:a3,start:b13,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b9,rightstick:b14,righttrigger:a5,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a2,righty:a3,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:a5,rightx:a2,righty:a3~,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:+a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:-a3,rightx:a2,righty:a4,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,guide:b10,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b13,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b14,b:b15,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b21,leftshoulder:b6,leftstick:b12,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b2,paddle2:b5,paddle3:b16,paddle4:b17,rightshoulder:b7,rightstick:b13,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b0,y:b1", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b12,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b14,paddle1:b2,paddle2:b5,paddle3:b16,paddle4:b17,rightshoulder:b7,rightstick:b13,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b12,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b2,paddle1:b16,paddle2:b17,paddle3:b14,paddle4:b15,rightshoulder:b7,rightstick:b13,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b4,b:b0,dpdown:b56,dpleft:b60,dpright:b52,dpup:b48,lefttrigger:a12,leftx:a0,lefty:a4,rightshoulder:b28,righttrigger:a16,rightx:a20,righty:a8,start:b36,x:b8,y:b12", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b10,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b8,x:b2,y:b3", "a:b2,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a3,righty:a4,start:b11,x:b3,y:b0", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a4,rightx:a2,righty:a3,start:b7,x:b2,y:b3", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b0,y:b1", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,rightshoulder:b5,rightstick:b11,righttrigger:b7,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b1,b:b2,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b7,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a5,righty:a2,start:b9", "a:b1,b:b0,back:b6,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b4,rightshoulder:b5,start:b7,x:b3,y:b2", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1~,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3~,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b22,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b2,b:b4,back:b16,dpdown:h0.8,dpleft:h0.2,dpright:h0.1,dpup:h0.4,leftshoulder:b12,lefttrigger:b16,leftx:a0,lefty:a2,rightshoulder:b14,rightx:a6~,righty:a4,start:b18,x:b0,y:b6", "a:b4,b:b0,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:a12,leftx:a0,lefty:a4,rightshoulder:b28,righttrigger:a16,rightx:a20,righty:a8,start:b36,x:b8,y:b12", "a:b1,b:b2,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:a4,rightx:a5,righty:a2,start:b9,x:b0,y:b3", "a:b1,b:b4,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b0,y:b3", "a:b0,b:b2,dpdown:b28,dpleft:b30,dpright:b26,dpup:b24,leftshoulder:b10,lefttrigger:b14,rightshoulder:b12,righttrigger:b4,start:b18,x:b6,y:b8", "a:b1,b:b0,back:b8,dpdown:b13,dpleft:b12,dpright:b14,dpup:b11,guide:b10,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b8,b:b12,back:b32,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b44,leftshoulder:b16,lefttrigger:b24,leftx:a0,lefty:a4,rightshoulder:b20,righttrigger:b28,rightx:a8,righty:a12,start:b36,x:b0,y:b4", "a:b4,b:b8,back:b32,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b16,leftstick:b40,lefttrigger:b24,leftx:a0,lefty:a4,rightshoulder:b20,rightstick:b44,righttrigger:b28,rightx:a8,righty:a12,start:b36,x:b0,y:b12", "a:b0,b:b1,back:b9,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b8,x:b3,y:b4", "a:b0,b:b1,back:b8,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b2,start:b9,x:b3,y:b4", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b21,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b2,y:b3", "+rightx:b8,+righty:b7,-rightx:b3,-righty:b2,a:b1,b:b0,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b13,rightshoulder:b5,righttrigger:b10,start:b9", "a:b0,b:b1,back:b17,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b4,leftstick:b7,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a5,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,lefttrigger:a2,leftx:a0,lefty:a1,righttrigger:a5,rightx:a3,righty:a4,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b8,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a4,righty:a3,start:b9,x:b3,y:b0", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b2,dpdown:+a2,dpleft:-a0,dpright:+a0,dpup:-a2,lefttrigger:b14,rightshoulder:b10,righttrigger:b4,start:b12,x:b6,y:b8", "a:b1,b:b2,back:b8,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,leftshoulder:b6,lefttrigger:b7,rightshoulder:b5,righttrigger:b4,start:b9,x:b0,y:b3", "a:b0,b:b4,back:b2,dpdown:+a4,dpleft:-a0,dpright:+a0,dpup:-a4,leftshoulder:b6,rightshoulder:b7,start:b3,x:b1,y:b5", "a:b2,b:b1,back:b8,dpdown:+a4,dpleft:-a3,dpright:+a3,dpup:-a4,leftshoulder:b4,rightshoulder:b5,start:b9,x:b3,y:b0", "a:b14,b:b13,back:b0,dpdown:b6,dpleft:b7,dpright:b5,dpup:b4,guide:b16,leftshoulder:b10,leftstick:b2,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b11,rightstick:b3,righttrigger:b9,rightx:a2,righty:a3,start:b1,x:b15,y:b12", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:-a2,rightx:a3,righty:a4,start:b9,x:b0,y:b3", "a:b1,b:b3,back:b15,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b20,leftshoulder:b11,leftx:a1,lefty:a3,rightshoulder:b12,rightx:a4,righty:a5,start:b16,x:b7,y:b9", "a:b2,b:b4,dpdown:b16,dpleft:b15,dpright:b14,dpup:b17,leftshoulder:b8,lefttrigger:a5,leftx:a0,lefty:a2,rightshoulder:b9,righttrigger:a4,start:b13,x:b0,y:b6", "a:b0,b:b1,back:b5,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b2,leftshoulder:b6,rightshoulder:b7,start:b8,x:b3,y:b4", "a:b2,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b8,x:b3,y:b0", "a:b2,b:b3,back:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b5,rightshoulder:b7,start:b6,x:b0,y:b1", "a:b2,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,rightx:a2,righty:a3,start:b11,x:b3,y:b0", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b8,x:b2,y:b3", "a:b0,b:b1,dpdown:b9,dpleft:b11,dpright:b10,dpup:b8,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1~,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3~,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b5,paddle2:b2,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b15,dpdown:b11,dpleft:b13,dpright:b12,dpup:b10,guide:b16,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1~,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3~,start:b14,x:b2,y:b3", "a:b0,b:b1,dpdown:b9,dpleft:b11,dpright:b10,dpup:b8,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1~,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3~,start:b12,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b6,dpdown:+a4,dpleft:-a0,dpright:+a0,dpup:-a4,leftshoulder:b4,rightshoulder:b5,start:b7,x:b3,y:b0", "a:b0,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b11,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,rightx:a2,righty:a3,start:b10,x:b1,y:b3", "a:b4,b:b2,back:b16,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b12,leftstick:b20,lefttrigger:b8,leftx:a0,lefty:a2,rightshoulder:b14,rightstick:b22,righttrigger:b10,rightx:a6,righty:a4,start:b18,x:b6,y:b0", "a:b2,b:b4,back:b18,dpdown:+a2,dpleft:-a0,dpright:+a0,dpup:-a2,rightshoulder:b8,righttrigger:b10,start:b16,x:b0,y:b6", "a:b3,b:b6,back:b25,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b17,leftstick:b31,lefttrigger:b21,leftx:a1,lefty:a3,rightshoulder:b19,rightstick:b33,righttrigger:b23,rightx:a4,righty:a5,start:b27,x:b11,y:b13", "a:b4,b:b5,back:b7,dpdown:b3,dpleft:b0,dpright:b1,dpup:b2,guide:b8,leftshoulder:b11,lefttrigger:b12,leftx:a0,lefty:a1,start:b6,x:b10,y:b9", "a:b16,b:b15,back:b7,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b8,leftshoulder:b19,leftstick:b23,lefttrigger:b21,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b24,righttrigger:b22,rightx:a2,righty:a3,start:b6,x:b18,y:b17", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b10,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1~,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4~,start:b8,x:b2,y:b3", "a:b0,b:b1,back:b31,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b53,leftshoulder:b6,leftstick:b13,lefttrigger:a6,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a5,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b16,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b4,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,paddle1:b11,paddle2:b13,paddle3:b12,paddle4:b14,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a6,rightx:a2,righty:a5,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b2,b:b1,guide:b8,leftshoulder:b6,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b4,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b2,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b8,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:b7,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,start:b7,x:b2,y:b3", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b7,lefttrigger:b6,rightshoulder:b9,righttrigger:b8,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,lefttrigger:a8,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b11,x:b4,y:b3", "a:b1,b:b0,back:b10,dpdown:b122,dpleft:b119,dpright:b120,dpup:b117,leftshoulder:b6,rightshoulder:b7,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b17,paddle2:b16,paddle3:b2,paddle4:b5,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b2,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b17,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b12,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b11,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,rightshoulder:b4,righttrigger:b5,start:b9,x:b3,y:b0", "a:b2,b:b1,back:b8,leftx:a0,lefty:a1,rightshoulder:b4,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b10,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b36,paddle1:b52,paddle2:b53,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b21,paddle1:b22,paddle2:b23,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b4,start:b3", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b6,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a4,rightx:a2,righty:a3,start:b8,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b3,y:b2", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b6,lefttrigger:+a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:-a4,rightx:a2,righty:a3,start:b8,x:b2,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b30,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b5,b:b3,back:b12,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b8,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b14,rightshoulder:b9,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b13,x:b4,y:b2", "a:b2,b:b1,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,start:b9,x:b3,y:b0", "a:b2,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a5,righty:a2,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b14,leftshoulder:b4,leftstick:b10,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b20,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,paddle1:b12,paddle2:b11,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b21,leftshoulder:b6,leftstick:b12,lefttrigger:a5,leftx:a0,lefty:a1,misc1:b14,paddle1:b2,paddle2:b5,paddle3:b16,paddle4:b17,rightshoulder:b7,rightstick:b13,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,misc1:b11,misc2:b12,misc3:b13,misc4:b14,misc5:b19,paddle1:b15,paddle2:b16,paddle3:b17,paddle4:b18,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b6,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b3,y:b2", "a:b1,b:b0,back:b8,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,guide:b16,leftshoulder:b4,leftstick:b14,lefttrigger:b6,leftx:a1,lefty:a0,rightshoulder:b5,rightstick:b15,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b33,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b16,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b0,back:b10,dpdown:b7,dpleft:b8,dpright:b9,dpup:b6,leftshoulder:b4,lefttrigger:b12,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b13,start:b15,x:b2,y:b3", "a:b1,b:b0,back:b12,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,leftshoulder:b4,leftstick:b13,lefttrigger:b14,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b16,righttrigger:b15,start:b17,x:b2,y:b3", "a:b0,b:b1,back:b12,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,guide:b16,leftshoulder:b4,leftstick:b14,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b15,righttrigger:b7,rightx:a2,righty:a3,start:b13,x:b3,y:b2", "a:a2,b:b2,back:b8,guide:b3,leftshoulder:b6,leftstick:b0,leftx:a0,lefty:a1,rightshoulder:b7,start:b9,x:b4,y:b5", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b9,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b12,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:+a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b11,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b0,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,lefttrigger:a2,rightshoulder:b5,righttrigger:a5,start:b7,x:b3,y:b2", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,rightshoulder:b5,rightstick:b11,righttrigger:a4,start:b9,touchpad:b13,x:b0,y:b3", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b0,b:b1,back:b8,guide:b10,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b13,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,misc2:b2,paddle1:b19,paddle2:b18,paddle3:b15,paddle4:b5,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b1,b:b2,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b7,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a5,righty:a2,start:b9", "a:b0,b:b1,back:b4,x:b2,y:b3", "a:b8,b:b9,back:b12,x:b10,y:b11", "b:b3,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b9,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b1,start:b7,x:b2,y:b0", "a:b1,b:b0,back:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,start:b5,x:b3,y:b2", "a:b3,b:b4,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b2,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b5,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b0,y:b1", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b161,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:+a5,rightx:a4,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b5,leftshoulder:b6,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b10,rightx:a3,righty:a4,start:b8,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b5,rightshoulder:b6,righttrigger:b7,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,lefttrigger:a2,rightshoulder:b5,righttrigger:a5,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b9,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b2,b:b3,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b0,y:b1", "a:b2,b:b1,back:b8,leftshoulder:b6,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,start:b9,x:b3,y:b0", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,rightshoulder:b7,start:b8,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b2,rightstick:b9,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,misc1:b11,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,paddle1:b12,paddle2:b14,paddle3:b13,paddle4:b15,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b17,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a6,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a5,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,paddle1:b11,paddle2:b13,paddle3:b12,paddle4:b14,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b0,back:b6,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,start:b7,x:b3,y:b2", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b1,b:b0,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b5,rightx:a5~,righty:a2~,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b9,dpdown:b15,dpleft:b16,dpright:b17,dpup:b14,guide:b11,leftshoulder:b5,leftstick:b12,lefttrigger:b7,leftx:a0,lefty:a1,misc1:b4,rightshoulder:b6,rightstick:b13,righttrigger:b8,rightx:a2,righty:a3,start:b10,x:b3,y:b2", "a:b16,b:b15,back:b4,leftshoulder:b6,leftstick:b12,leftx:a1,lefty:a0~,rightshoulder:b8,start:b9,x:b14,y:b17", "a:b1,b:b2,back:b9,leftshoulder:b4,leftstick:b10,leftx:a1~,lefty:a0,rightshoulder:b6,start:b8,x:b0,y:b3", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b11,leftshoulder:b5,leftstick:b12,lefttrigger:b7,leftx:a0,lefty:a1,misc1:b4,rightshoulder:b6,rightstick:b13,righttrigger:b8,rightx:a2,righty:a3,start:b10,x:b3,y:b2", "a:b0,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b16,dpup:b13,guide:b10,leftshoulder:b4,leftstick:b11,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "+rightx:b2,+righty:b3,-rightx:b4,-righty:b10,a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,lefttrigger:b8,leftx:a0,lefty:a1,misc1:b5,rightshoulder:b7,righttrigger:b9,start:b11", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,misc1:b3,rightshoulder:b2,righttrigger:b4,start:b5", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:b6,rightshoulder:b5,righttrigger:b7,start:b9,x:b3,y:b2", "a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b5,lefttrigger:b7,rightshoulder:b6,righttrigger:b8,start:b10,x:b3,y:b2", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b13,leftshoulder:b4,leftstick:b8,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a4,rightx:a2,righty:a3,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b14,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b16,leftshoulder:b4,leftstick:b7,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b8,rightshoulder:b5,rightstick:b8,righttrigger:a4,rightx:a2,righty:a5,start:b6,x:b2,y:b3", "a:b1,b:b0,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,guide:b12,leftshoulder:b4,leftstick:b14,lefttrigger:b13,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b15,righttrigger:b16,start:b17,x:b2,y:b3", "a:b0,b:b3,back:b14,dpdown:b9,dpleft:b10,dpright:b11,dpup:b8,leftshoulder:b4,leftstick:b6,lefttrigger:b12,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:b13,rightx:a3,righty:a4,start:b16,x:b1,y:b2", "a:b0,b:b1,back:b6,dpdown:b13,dpleft:b14,dpright:b13,dpup:b14,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b7,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b7,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b2,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,leftshoulder:b5,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2~,righty:a3,start:b8", "a:b0,b:b1,back:b8,dpdown:b14,dpleft:b15,dpright:b16,dpup:b13,guide:b10,leftshoulder:b4,leftstick:b11,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b3,y:b2", "a:b14,b:b13,back:b0,dpdown:b6,dpleft:b7,dpright:b5,dpup:b4,guide:b16,leftshoulder:b10,leftstick:b1,lefttrigger:a12,leftx:a0,lefty:a1,rightshoulder:b11,rightstick:b2,righttrigger:a13,rightx:a2,righty:a3,start:b3,x:b15,y:b12", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b11,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b3,y:b2", "a:b2,b:b0,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b5,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:b6,start:b9,x:b1,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,rightshoulder:b5,righttrigger:a4,start:b9,touchpad:b13,x:b0,y:b3", "a:b0,b:b1,back:b8,leftshoulder:b5,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b4,righttrigger:b6,start:b9,x:b2,y:b3", "a:b0,b:b4,back:b2,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b3,x:b1,y:b5", "a:b5,b:b3,back:b8,dpdown:b10,dpleft:b12,dpright:b11,dpup:b9,leftshoulder:b6,lefttrigger:-a4,leftx:a0,lefty:a1,rightshoulder:b7,righttrigger:-a5,rightx:a2,righty:a3,start:b1,x:b4,y:b2", "a:b1,b:b4,back:b2,dpdown:b13,dpleft:b14,dpright:b15,dpup:b12,leftshoulder:b6,rightshoulder:b7,start:b3,x:b0,y:b5", "a:b0,b:b1,back:b6,dpdown:b14,dpleft:b11,dpright:b12,dpup:b13,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b13,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,touchpad:b13,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b12,leftshoulder:b4,lefttrigger:b6,misc1:b13,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b4,righttrigger:b5,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b0", "a:b1,b:b2,back:b8,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,misc1:b10,rightshoulder:b5,righttrigger:b7,start:b9,x:b0,y:b3", "a:b0,b:b1,x:b3,y:b4,back:b10,guide:b12,start:b11,leftstick:b13,rightstick:b14,leftshoulder:b6,rightshoulder:b7,dpup:h0.1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,leftx:a0,lefty:a1,rightx:a2,righty:a3,lefttrigger:a5,righttrigger:a4", "a:b1,b:b0,back:b8,dpdown:b14,dpleft:b15,dpright:b16,dpup:b13,leftshoulder:b4,leftstick:b11,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b1,b:b5,back:b2,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,start:b3,x:b0,y:b4", "a:b1,b:b0,back:b10,dpdown:b15,dpleft:b16,dpright:b17,dpup:b14,leftshoulder:b6,lefttrigger:b8,rightshoulder:b7,righttrigger:b9,start:b11,x:b4,y:b3", "a:b0,b:b1,back:b6,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b7,lefttrigger:b6,rightshoulder:b2,righttrigger:b5,x:b3,y:b4", "a:b2,b:b3,back:b11,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a3,righty:a2,start:b10,x:b0,y:b1", "a:b1,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b11,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,rightx:a3,righty:a2,start:b8,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a3,righty:a2,start:b12,x:b0,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a4,start:b9,x:b0,y:b3", "a:b2,b:b3,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a3,righty:a2,x:b0,y:b1", "a:b1,b:b2,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:b7,rightx:a3,righty:a2,start:b8,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b15,leftshoulder:b6,leftx:a0,lefty:a1,rightshoulder:b7,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b8,leftshoulder:b6,leftstick:b10,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b2,rightstick:b11,righttrigger:b3,start:b9,x:b4,y:b5", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b10,leftshoulder:b4,leftstick:b8,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b11,rightshoulder:b5,rightstick:b9,righttrigger:a4,rightx:a2,righty:a5,start:b7,x:b2,y:b3", "a:b1,b:b2,back:b8,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b7,rightshoulder:b5,righttrigger:b4,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,start:b11,x:b3,y:b4", "a:b1,b:b2,back:b8,dpdown:b13,dpleft:b15,dpright:b14,dpup:b12,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,rightx:a2,righty:a3,start:b9,x:b0,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a3,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,guide:b11,leftshoulder:b4,leftstick:b8,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:b7,rightx:a2,righty:a3,start:b12,x:b2,y:b3", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b32,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:a5,rightx:a3,righty:a4,start:b7,x:b2,y:b3", "a:b0,b:b2,back:b7,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b6,lefttrigger:b4,rightshoulder:b9,righttrigger:b5,start:b8,x:b1,y:b3", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a3,leftx:a0,lefty:a1,misc1:b13,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a5,start:b9,x:b0,y:b3", "a:b2,b:b1,back:b6,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b5,start:b7,x:b3,y:b0", "a:b1,b:b2,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b12,leftshoulder:b4,leftstick:b10,lefttrigger:a1~,leftx:a0,paddle1:b7,paddle2:b6,rightshoulder:b5,rightstick:b11,righttrigger:a2~,start:b9,x:b0,y:b3", "a:b2,b:b4,back:b11,leftshoulder:b6,leftstick:b10,lefttrigger:b7,leftx:a0,lefty:a1,rightshoulder:b8,rightstick:b0,righttrigger:b9,start:b1,x:b3,y:b5", "a:b0,b:b2,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b6,rightstick:b11,righttrigger:b9,rightx:a2,righty:a3,x:b1,y:b3", "a:b0,b:b1,back:b8,leftshoulder:b4,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b7,start:b9,x:b3,y:b2", "a:b11,b:b12,back:b15,dpdown:b6,dpleft:b3,dpright:b4,dpup:b5,leftshoulder:b17,leftstick:b21,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b22,righttrigger:a2,rightx:a3,righty:a4,start:b16,x:b13,y:b14", "a:b1,b:b2,back:b9,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,rightshoulder:b4,righttrigger:b5,start:b8,x:b0,y:b3", "a:b2,b:b1,back:b8,dpdown:a0,dpleft:a1,dpright:a2,dpup:a4,start:b9", "a:b0,b:b1,back:b6,dpdown:b14,dpleft:b15,dpright:b13,dpup:b12,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,paddle1:b11,paddle2:b10,rightshoulder:b5,righttrigger:a3,start:b7,x:b2,y:b3", "a:b2,b:b3,back:b10,dpdown:+a5,dpleft:-a4,dpright:+a4,dpup:-a5,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a7,leftx:a0,lefty:a1,paddle1:b15,paddle2:b16,rightshoulder:b7,rightstick:b14,righttrigger:a6,rightx:a2,righty:a3,start:b11,x:b4,y:b5", "a:b2,b:b3,back:b10,dpdown:b18,dpleft:b19,dpright:b20,dpup:b17,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:b8,leftx:a0,lefty:a1,paddle1:b16,paddle2:b15,rightshoulder:b7,righttrigger:b9,rightx:a2,righty:a3,start:b11,x:b4,y:b5", "a:b2,b:b3,back:b10,dpdown:b18,dpleft:b19,dpright:b20,dpup:b17,guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a7,leftx:a0,lefty:a1,paddle1:b16,paddle2:b15,rightshoulder:b7,righttrigger:a6,rightx:a2,righty:a3,start:b11,x:b4,y:b5", "a:b3,b:b4,back:b11,dpdown:b17,dpleft:b18,dpright:b19,dpup:b16,guide:b13,leftshoulder:b7,leftstick:b14,lefttrigger:a9,leftx:a0,lefty:a1,rightshoulder:b8,rightstick:b15,righttrigger:a8,rightx:a2,righty:a3,start:b12,x:b5,y:b6", "a:b3,b:b4,back:b11,dpdown:b17,dpleft:b18,dpright:b19,dpup:b16,guide:b13,leftshoulder:b7,leftstick:b14,lefttrigger:a9,leftx:a0,lefty:a1,misc1:b2,paddle1:b21,paddle2:b20,paddle3:b23,paddle4:b22,rightshoulder:b8,rightstick:b15,righttrigger:a8,rightx:a2,righty:a3,start:b12,x:b5,y:b6", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b10,lefttrigger:b4,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b11,righttrigger:b5,rightx:a3,righty:a2,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b10,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b11,righttrigger:a4,rightx:a2,righty:a3,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b14,dpdown:b11,dpleft:b12,dpright:b13,dpup:b10,guide:b7,leftshoulder:b4,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b9,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b11,lefttrigger:b6,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b12,righttrigger:b7,rightx:a2,righty:a3,start:b9,x:b3,y:b2", "a:b0,b:b1,back:b15,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b16,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b136,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b6,leftstick:b13,lefttrigger:a6,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a5,rightx:a2,righty:a3,start:b11,x:b3,y:b4", "a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b20,leftshoulder:b6,leftstick:b13,lefttrigger:a7,leftx:a0,lefty:a1,rightshoulder:b7,rightstick:b14,righttrigger:a6,rightx:a2,righty:a5,start:b11,x:b3,y:b4", "a:b4,b:b3,back:b6,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b9,leftshoulder:b2,leftx:a0,lefty:a1,rightshoulder:b5,start:b7,x:b1,y:b0", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b19,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b15,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b5,leftshoulder:b9,lefttrigger:a4,rightshoulder:b10,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b20,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b19,y:b2", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b19,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftx:a0,lefty:a1,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftx:a0,lefty:a1,rightx:a2,righty:a3,start:b6", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b28,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b4,rightstick:b29,righttrigger:b7,start:b5,x:b30,y:b2", "a:b0,b:b2,back:b4,dpdown:b12,dpleft:b13,dpright:b14,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,paddle1:b18,paddle2:b17,rightshoulder:b15,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b1,y:b3", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b17,leftshoulder:b9,lefttrigger:a5,rightshoulder:b10,righttrigger:a4,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,guide:b17,leftshoulder:b9,lefttrigger:a4,rightshoulder:b10,righttrigger:a5,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftx:a0,lefty:a1,rightshoulder:b9,righttrigger:b10,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b20,righttrigger:a5,start:b10,x:b19,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,righttrigger:b18,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:a4,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b9,righttrigger:b10,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,righttrigger:b10,start:b18,x:b19,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,righttrigger:a5,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,lefttrigger:a4,leftx:b0,lefty:b1,rightshoulder:b10,righttrigger:a5,rightx:b2,righty:b3,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b17,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,righttrigger:b18,rightx:a2,righty:a3,start:b6", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftx:a0,lefty:a1,rightshoulder:b10,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b17,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b18,righttrigger:a5,rightx:a3,start:b10,x:b19,y:b2", "a:b1,b:b0,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,x:b3,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b19,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:a4,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b9,righttrigger:b10,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:b15,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b16,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b16,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b2,y:b17", "a:b0,b:b1,back:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b3,rightshoulder:b31,start:b5,x:b30,y:b2", "a:b1,b:b0,back:b4,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b9,rightshoulder:b10,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftx:a0,lefty:a1,rightshoulder:b10,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b17,leftshoulder:b9,leftstick:b7,lefttrigger:b15,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b16,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b19,y:b2", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b17,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b18,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b19,y:b2", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b21,b:b20,back:b30,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b26,rightshoulder:b27,start:b31,x:b24,y:b23", "a:b10,b:b1,back:b16,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b19,leftshoulder:b4,leftstick:b17,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b18,righttrigger:b9,rightx:a2,righty:a3,start:b15,x:b3,y:b6", "a:b0,b:b1,back:b15,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b9,rightshoulder:b10,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftx:a0,lefty:a1,rightshoulder:b20,start:b18,x:b19,y:b2", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b4,leftx:a0,lefty:a1,rightshoulder:b20,start:b10,x:b19,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftx:a0,lefty:a1,rightshoulder:b10,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftx:a0,lefty:a1,rightshoulder:b10,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,x:b2,y:b3", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a4,start:b6,x:b2,y:b3", "a:b23,b:b22,back:b29,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,rightshoulder:b25,righttrigger:b26,start:b30,x:b24,y:b21", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,start:b6", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b14,dpright:b13,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:+a5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:+a4,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b0,y:b2", "a:b1,b:b19,back:b17,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b0,y:b2", "a:b23,b:b24,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b25,lefttrigger:b27,leftx:a0,lefty:a1,rightshoulder:b26,righttrigger:b28,rightx:a2,righty:a3,start:b30,x:b21,y:b22", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftx:a0,lefty:a1,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,paddle1:b17,paddle2:b18,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b16,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b19,leftshoulder:b4,leftstick:b17,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b18,righttrigger:b9,rightx:a2,righty:a3,start:b15,x:b3,y:b6", "a:b0,b:b1,back:b15,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a5,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a3,rightx:a4,righty:a5,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b0,y:b2", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b20,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b3,righttrigger:b9,rightx:a2,righty:a3,start:b18,x:b0,y:b2", "a:b1,b:b17,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b4,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b16,x:b0,y:b2", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,start:b18", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b19,y:b2", "+rightx:b6,+righty:b7,-rightx:b17,-righty:b5,a:b1,b:b0,leftshoulder:b3,lefttrigger:b8,leftx:a0,lefty:a1,rightshoulder:b20,start:b18", "a:b1,b:b19,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightx:a2,righty:a3,start:b18", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b15,rightshoulder:b16,start:b10,x:b2,y:b3", "a:b1,b:b0,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b17,rightshoulder:b18,start:b10,x:b3,y:b2", "a:b24,b:b25,leftshoulder:b23,lefttrigger:b27,leftx:a0,lefty:a1,rightshoulder:b26,righttrigger:b28,x:b21,y:b22", "a:b23,b:b24,back:b30,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b26,leftstick:b22,lefttrigger:b28,leftx:a0,lefty:a1,rightshoulder:b27,rightstick:b25,righttrigger:b29,rightx:a2,righty:a3,start:b31,x:b20,y:b21", "a:b22,b:b23,back:b28,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b24,leftstick:b30,lefttrigger:b25,leftx:a0,lefty:a1,rightshoulder:b26,rightstick:b31,righttrigger:b27,rightx:a3,righty:a2,start:b29,x:b20,y:b21", "a:b1,b:b3,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b0,y:b2", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b22,b:b23,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b25,lefttrigger:b27,leftx:a0,lefty:a1,rightshoulder:b26,righttrigger:b28,rightx:a2,righty:a3,start:b30,x:b21,y:b24", "a:b22,b:b21,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,lefttrigger:b25,leftx:a0,lefty:a1,rightshoulder:b28,righttrigger:b26,rightx:a5,righty:a2,start:b30,x:b23,y:b24", "a:b1,b:b19,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightx:a2,righty:a3,start:b18", "a:b21,b:b22,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b26,lefttrigger:b28,rightshoulder:b27,righttrigger:b23,start:b30,x:b24,y:b25", "a:b23,b:b22,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b31,leftshoulder:b27,lefttrigger:b25,leftx:a0,lefty:a1,rightshoulder:b28,righttrigger:b26,rightx:a2,righty:a3,start:b30,x:b24,y:b21", "a:b23,b:b24,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b0,leftshoulder:b25,lefttrigger:b27,leftx:a0,lefty:a1,rightshoulder:b26,righttrigger:b28,rightx:a2,righty:a3,start:b30,x:b21,y:b22", "a:b22,b:b23,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b25,leftstick:b31,lefttrigger:b27,rightshoulder:b26,rightstick:b0,righttrigger:b28,rightx:a0,righty:a1,start:b30,x:b21,y:b24", "a:b23,b:b22,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,rightshoulder:b25,righttrigger:b26,start:b30,x:b24,y:b21", "a:b1,b:b0,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,start:b9,x:b2,y:b3", "a:b24,b:b23,back:b25,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b27,lefttrigger:b29,rightshoulder:b78,rightx:a0,righty:a1~,start:b26,x:b22,y:b21", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b20,lefttrigger:b9,rightshoulder:b19,righttrigger:b10,start:b17,x:b2,y:b3", "a:b21,b:b22,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b25,lefttrigger:b27,leftx:a0,lefty:a1,rightshoulder:b26,righttrigger:b28,rightx:a2,righty:a3,start:b30,x:b23,y:b24", "a:b0,b:b1,back:b7,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,rightshoulder:b20,start:b17,x:b19,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,rightshoulder:b20,start:b17,x:b19,y:b2", "a:b0,b:b1,back:b5,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,rightshoulder:b20,start:b18,x:b19,y:b2", "a:b1,b:b2,back:b5,leftstick:b8,leftx:a1~,lefty:a0,start:b6,x:b0,y:b3", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,rightshoulder:b20,start:b18,x:b19,y:b2", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b4,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b16,x:b17,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,leftshoulder:b9,leftstick:b7,lefttrigger:b17,leftx:a0,lefty:a1,misc1:b5,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b15,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b9,leftstick:b7,lefttrigger:b17,misc1:b5,rightshoulder:b10,rightstick:b8,righttrigger:b18,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b2,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:b10,rightx:a2,righty:a3,start:b18,y:b3", "+rightx:b17,+righty:b10,-rightx:b2,-righty:b19,a:b1,b:b0,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,misc1:b7,rightshoulder:b20,righttrigger:b15,start:b18", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,rightshoulder:b20,start:b18,x:b19,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b2,dpdown:b18,dpleft:b15,dpright:b16,dpup:b17,leftshoulder:b3,leftstick:b9,lefttrigger:b5,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b10,righttrigger:b7,rightx:a3,righty:a4,x:b1,y:b19", "a:b0,b:b2,dpdown:b18,dpleft:b15,dpright:b6,dpup:b17,leftshoulder:b3,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,x:b1,y:b19", "a:b1,b:b17,back:h0.2,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b4,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b16,x:b0,y:b2", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:b9,rightshoulder:b20,righttrigger:b10,start:b18,x:b0,y:b2", "a:b23,b:b22,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b27,lefttrigger:b25,leftx:a0,lefty:a1,rightshoulder:b28,righttrigger:b26,rightx:a3,righty:a2,start:b30,x:b24,y:b21", "a:b1,b:b17,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b4,lefttrigger:+a3,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:+a4,rightx:a2,righty:a5,start:b16,x:b0,y:b2", "a:b1,b:b17,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b4,lefttrigger:+a2,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:+a3,rightx:a4,righty:a5,start:b16,x:b0,y:b2", "a:b1,b:b17,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b4,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:a4,rightx:a2,righty:a5,start:b16,x:b0,y:b2", "a:b1,b:b16,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b4,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:a4,rightx:a2,righty:a5,start:b17,x:b0,y:b2", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a5,start:b18,x:b0,y:b2", "a:b1,b:b17,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b4,lefttrigger:a3,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:a4,rightx:a2,righty:a5,start:b16,x:b0,y:b2", "a:b1,b:b17,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b4,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b6,righttrigger:a3,rightx:a4,righty:a5,start:b16,x:b0,y:b2", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,misc1:b8,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a5,start:b18,x:b0,y:b2", "a:b0,b:b1,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b20,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:b3,righttrigger:b9,rightx:a2,righty:a3,start:b18,x:b19,y:b2", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,x:b2,y:b3", "a:b21,b:b22,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b25,lefttrigger:b26,rightshoulder:b27,righttrigger:b28,start:b30,x:b23,y:b24", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b17,rightshoulder:b18,start:b10,x:b2,y:b3", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b17,lefttrigger:b18,leftx:a0,lefty:a1,start:b10,x:b2,y:b3", "a:b1,b:b0,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b17,paddle2:b18,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,paddle1:b17,paddle2:b18,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,paddle1:b19,paddle2:b20,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b3,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,start:b6", "+rightx:b17,+righty:b15,-rightx:b18,-righty:b6,a:b10,b:b9,dpdown:b19,dpleft:b1,dpright:b0,dpup:b2,leftshoulder:b7,lefttrigger:b20,leftx:a0,lefty:a1,rightshoulder:b5,start:b3", "a:b1,b:b20,back:b19,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b9,rightshoulder:b10,start:b2,x:b0,y:b3", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b3,leftstick:b15,lefttrigger:b9,leftx:a0,lefty:a1,misc1:b7,rightshoulder:b20,rightstick:b6,righttrigger:b10,rightx:a2,righty:a3,start:b18,x:b0,y:b2", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b21,b:b22,back:b23,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,start:b24", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,lefttrigger:b10,leftx:a0,lefty:a1,rightshoulder:a4,righttrigger:a5,x:b2,y:b3", "a:b0,b:b1,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b9,lefttrigger:b10,rightshoulder:b20,righttrigger:b19,start:b17,x:b2,y:b3", "a:b0,b:b1,back:b9,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b3,rightshoulder:b20,start:b10,x:b19,y:b2", "a:b1,b:b0,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,rightshoulder:b10,start:b6,x:b3,y:b2", "a:b19,b:b1,back:b17,dpdown:+a1,dpleft:-a0,dpright:+a0,dpup:-a1,leftshoulder:b9,lefttrigger:b3,rightshoulder:b10,righttrigger:b20,start:b18,x:b2,y:b0", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,misc1:b8,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b21,b:b22,back:b27,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b25,leftx:a0,lefty:a1,rightshoulder:b26,start:b28,x:b23,y:b24", "a:b1,b:b19,back:b17,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftx:a0,lefty:a1,rightshoulder:b20,rightx:a3,righty:a4,start:b18,x:b0,y:b2", "a:b0,b:b1,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,lefttrigger:b9,leftx:a0,lefty:a1,rightshoulder:b20,righttrigger:b10,rightx:a2,righty:a3,x:b19,y:b2", "a:b0,b:b1,leftshoulder:b3,leftstick:b17,lefttrigger:b9,leftx:a0,rightshoulder:b20,rightstick:b18,righttrigger:b10,rightx:a2,x:b19,y:b2", "a:b25,b:b23,back:b27,guide:b30,leftx:a0,lefty:a1,rightshoulder:b21,righttrigger:b22,start:b28,x:b29,y:b24", "a:b21,b:b22,back:b27,leftshoulder:b25,leftx:a0,lefty:a1,rightshoulder:b26,start:b27,x:b23,y:b24", "a:b23,b:b22,back:b27,leftshoulder:b25,leftx:a0,lefty:a1,rightshoulder:b26,start:b28,x:b24,y:b21", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b22,b:b21,back:b28,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b26,leftstick:b30,lefttrigger:b24,leftx:a0,lefty:a1,rightshoulder:b27,rightstick:b31,righttrigger:b25,rightx:a3,righty:a2,start:b29,x:b23,y:b20", "a:b0,b:b1,back:b6,guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:a3,start:b7,x:b2,y:b3", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,leftx:a0,lefty:a1,paddle1:b24,paddle2:b23,rightshoulder:b10,rightstick:b8,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b23,b:b22,back:b29,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b27,lefttrigger:b25,leftx:a0,lefty:a1,rightshoulder:b28,righttrigger:b26,rightx:a2,righty:a3,start:b30,x:b24,y:b21", "a:b0,b:b1,back:b4,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b15,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a4,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b19,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b16,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b17,y:b2", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b3,leftstick:b15,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b16,righttrigger:a5,rightx:a2,righty:a3,start:b10,x:b17,y:b2", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b4,leftshoulder:b3,leftstick:b8,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b17,y:b2", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b4,leftshoulder:b3,leftstick:b8,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b7,righttrigger:a5,rightx:a2,righty:a3,start:b10,x:b17,y:b2", "a:b0,b:b1,back:b9,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b10,leftshoulder:b3,leftstick:b15,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b18,rightstick:b16,righttrigger:a5,rightx:a3,righty:a4,x:b17,y:b2", "a:b0,b:b1,back:b15,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a5,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a6,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,guide:b5,leftshoulder:b9,leftstick:b7,lefttrigger:a4,leftx:a0,lefty:a1,misc1:b15,rightshoulder:b10,rightstick:b8,righttrigger:a5,rightx:a2,righty:a3,start:b6,x:b2,y:b3", "a:b0,b:b1,back:b4,dpdown:b12,dpleft:b13,dpright:b14,dpup:b11,leftshoulder:b9,leftstick:b7,lefttrigger:a7,leftx:a0,lefty:a1,rightshoulder:b10,rightstick:b8,righttrigger:a6,rightx:a2,righty:a5,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,leftshoulder:b4,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:a5,rightx:a3,righty:a4,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b8,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b6,leftshoulder:b4,rightshoulder:b5,x:b2,y:b3", "a:b1,b:b0,back:b4,dpdown:b7,dpleft:b8,dpright:b9,dpup:b10,guide:b2,leftshoulder:b11,lefttrigger:b12,rightshoulder:b13,righttrigger:b14,start:b3,x:b6,y:b5", "a:b3,b:b2,back:b6,dpdown:b9,dpleft:b10,dpright:b11,dpup:b12,guide:b4,leftshoulder:b13,leftstick:b14,lefttrigger:+a2,leftx:a0,lefty:a1~,paddle1:b1,paddle2:b0,rightshoulder:b16,rightstick:b17,righttrigger:+a5,rightx:a3,righty:a4~,start:b5,x:b8,y:b7", "a:b1,b:b0,back:b4,dpdown:b7,dpleft:b8,dpright:b9,dpup:b10,guide:b2,leftshoulder:b11,leftstick:b12,lefttrigger:b13,leftx:a0,lefty:a1~,rightshoulder:b14,rightstick:b15,righttrigger:b16,rightx:a2,righty:a3~,start:b3,x:b6,y:b5", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,righttrigger:a5,rightx:a3,righty:a4,start:b6,x:b2,y:b3", "a:b0,b:b1,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,rightshoulder:b5,start:b6,x:b2,y:b3", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b0,b:b2,leftshoulder:b4,rightshoulder:b5,x:b1,y:b3", "+leftx:h0.1,+lefty:h0.2,-leftx:h0.4,-lefty:h0.8,dpdown:b2,dpleft:b0,dpright:b3,dpup:b1,leftshoulder:b4,misc1:b6,rightshoulder:b5", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b3,y:b2", "+leftx:h0.2,+lefty:h0.4,-leftx:h0.8,-lefty:h0.1,a:b0,b:b2,guide:b6,leftshoulder:b4,rightshoulder:b5,x:b1,y:b3", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,misc1:b10,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b3,y:b2", "a:b1,b:b0,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,misc1:b11,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b3,y:b2", "+leftx:+a3,+lefty:+a1,-leftx:+a2,-lefty:+a4,back:b2,leftstick:b4,lefttrigger:+a7,paddle2:b3,x:b0,y:b1", "+rightx:+a3,+righty:+a1,-rightx:+a2,-righty:+a4,a:b0,b:b1,paddle1:b3,rightstick:b4,righttrigger:+a7,start:b2", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,touchpad:b11,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,misc1:b11,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b9,touchpad:b10,x:b2,y:b3", "a:b0,b:b2,leftx:a0,lefty:a1", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,paddle1:b10,paddle2:b12,paddle3:b11,paddle4:b13,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,guide:b9,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,paddle1:b11,paddle2:b13,paddle3:b12,paddle4:b14,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b10,x:b2,y:b3", "a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,leftshoulder:b4,leftstick:b6,lefttrigger:a2,leftx:a0,lefty:a1,misc1:b10,rightshoulder:b5,rightstick:b7,righttrigger:a5,rightx:a3,righty:a4,start:b9,x:b2,y:b3"];
var SDL_DB_ROWS = [
  ["03000000300f00000a01000000000000", 0, 0, 0],
  ["03000000fa190000918d000000000000", 0, 0, 0],
  ["03000000fa2d00000100000000000000", 1, 0, 1],
  ["03000000d0160000040d000000000000", 2, 0, 2],
  ["03000000d0160000050d000000000000", 2, 0, 2],
  ["03000000d0160000060d000000000000", 2, 0, 2],
  ["03000000d0160000070d000000000000", 2, 0, 2],
  ["03000000d0160000600a000000000000", 2, 0, 2],
  ["03000000c82d00001930000000000000", 3, 0, 3],
  ["03000000c82d00000031000000000000", 4, 0, 4],
  ["03000000c82d00000531000000000000", 5, 0, 4],
  ["03000000c82d00000951000000000000", 6, 0, 5],
  ["03000000008000000210000000000000", 7, 0, 6],
  ["030000003512000011ab000000000000", 8, 0, 7],
  ["03000000c82d00001028000000000000", 8, 0, 8],
  ["03000000c82d000011ab000000000000", 8, 0, 9],
  ["03000000801000000900000000000000", 8, 0, 6],
  ["03000000c82d00001038000000000000", 9, 0, 10],
  ["03000000c82d00000090000000000000", 10, 0, 9],
  ["03000000c82d00006a28000000000000", 11, 0, 11],
  ["03000000c82d00001251000000000000", 12, 0, 12],
  ["03000000c82d00001151000000000000", 13, 0, 12],
  ["03000000c82d00000150000000000000", 14, 0, 13],
  ["03000000c82d00000151000000000000", 14, 0, 14],
  ["03000000c82d00000650000000000000", 14, 0, 15],
  ["03000000c82d00005106000000000000", 14, 0, 16],
  ["03000000c82d00002090000000000000", 15, 0, 17],
  ["03000000c82d00000310000000000000", 16, 0, 18],
  ["03000000c82d00000451000000000000", 16, 0, 5],
  ["03000000c82d00002028000000000000", 16, 0, 10],
  ["03000000c82d00008010000000000000", 16, 0, 18],
  ["03000000c82d0000e002000000000000", 16, 0, 19],
  ["03000000c82d00000190000000000000", 17, 0, 9],
  ["03000000c82d00001590000000000000", 18, 0, 10],
  ["03000000c82d00006528000000000000", 18, 0, 9],
  ["03000000c82d00000290000000000000", 19, 0, 20],
  ["03000000c82d00003038000000000000", 19, 0, 20],
  ["03000000c82d00006928000000000000", 19, 0, 21],
  ["03000000c82d00002590000000000000", 20, 0, 22],
  ["030000003512000012ab000000000000", 21, 0, 23],
  ["03000000c82d000012ab000000000000", 21, 0, 24],
  ["03000000022000000090000000000000", 22, 0, 25],
  ["03000000203800000900000000000000", 22, 0, 25],
  ["03000000c82d00002038000000000000", 22, 0, 9],
  ["03000000c82d00000751000000000000", 23, 0, 26],
  ["03000000c82d00000851000000000000", 23, 0, 26],
  ["03000000c82d00000360000000000000", 24, 0, 27],
  ["03000000c82d00000361000000000000", 24, 0, 12],
  ["03000000c82d00000660000000000000", 24, 0, 12],
  ["03000000c82d00000960000000000000", 25, 0, 28],
  ["03000000c82d00000131000000000000", 26, 0, 9],
  ["03000000c82d00000231000000000000", 26, 0, 9],
  ["03000000c82d00000331000000000000", 26, 0, 9],
  ["03000000c82d00000431000000000000", 26, 0, 9],
  ["03000000c82d00002867000000000000", 27, 0, 29],
  ["03000000c82d00000130000000000000", 28, 0, 10],
  ["03000000c82d00000060000000000000", 29, 0, 30],
  ["03000000c82d00000061000000000000", 29, 0, 31],
  ["03000000102800000900000000000000", 30, 0, 32],
  ["03000000c82d000021ab000000000000", 30, 0, 32],
  ["03000000c82d00003028000000000000", 30, 0, 32],
  ["030000003512000020ab000000000000", 31, 0, 33],
  ["03000000c82d00000030000000000000", 31, 0, 32],
  ["03000000c82d00000351000000000000", 31, 0, 34],
  ["03000000c82d00001290000000000000", 31, 0, 32],
  ["03000000c82d000020ab000000000000", 31, 0, 10],
  ["03000000c82d00004028000000000000", 31, 0, 10],
  ["03000000c82d00006228000000000000", 31, 0, 32],
  ["03000000c82d00000021000000000000", 32, 0, 35],
  ["03000000c82d00000160000000000000", 32, 0, 31],
  ["03000000c82d00000161000000000000", 32, 0, 31],
  ["03000000c82d00000260000000000000", 33, 0, 31],
  ["03000000c82d00000261000000000000", 33, 0, 31],
  ["03000000c82d00001130000000000000", 34, 0, 36],
  ["03000000c82d00001230000000000000", 34, 0, 37],
  ["03000000c82d00001330000000000000", 34, 0, 38],
  ["03000000c82d00001260000000000000", 35, 0, 39],
  ["03000000c82d00000a31000000000000", 36, 0, 40],
  ["03000000c82d00001b30000000000000", 36, 0, 40],
  ["03000000c82d00001c30000000000000", 36, 0, 37],
  ["03000000c82d00001d30000000000000", 36, 0, 40],
  ["03000000c82d00001530000000000000", 37, 0, 41],
  ["03000000c82d00001630000000000000", 37, 0, 41],
  ["03000000c82d00001730000000000000", 37, 0, 41],
  ["03000000c82d00000121000000000000", 38, 0, 41],
  ["03000000a00500003232000000000000", 39, 0, 42],
  ["03000000c82d00001890000000000000", 40, 0, 32],
  ["03000000c82d00003032000000000000", 40, 0, 43],
  ["030000008f0e00001200000000000000", 41, 0, 44],
  ["03000000c01100000355000000000000", 42, 0, 45],
  ["03000000fa190000f0ff000000000000", 43, 0, 46],
  ["03000000d1180000402c000000000000", 44, 0, 47],
  ["030000006f0e00008801000000000000", 45, 0, 48],
  ["03000000341a00003608000000000000", 46, 0, 49],
  ["030000006f0e00000263000000000000", 46, 0, 49],
  ["030000006f0e00001101000000000000", 46, 0, 49],
  ["030000006f0e00001401000000000000", 46, 0, 49],
  ["030000006f0e00001402000000000000", 46, 0, 49],
  ["030000006f0e00001901000000000000", 46, 0, 49],
  ["030000006f0e00001a01000000000000", 46, 0, 49],
  ["030000006f0e00001301000000000000", 47, 0, 50],
  ["030000006f0e00001302000000000000", 47, 0, 50],
  ["030000006f0e00001304000000000000", 47, 0, 50],
  ["030000006f0e00001413000000000000", 47, 0, 49],
  ["030000006f0e00003901000000000000", 47, 0, 50],
  ["03000000ab1200000103000000000000", 47, 0, 51],
  ["03000000ad1b000000f9000000000000", 47, 0, 52],
  ["03000000100000008200000000000000", 48, 0, 53],
  ["030000007c1800000006000000000000", 49, 0, 54],
  ["03000000491900001904000000000000", 50, 0, 55],
  ["03000000710100001904000000000000", 50, 0, 56],
  ["0300000008100000e501000000000000", 51, 0, 57],
  ["03000000020500000913000000000000", 52, 0, 58],
  ["03000000373500000710000000000000", 52, 0, 41],
  ["03000000373500004610000000000000", 52, 0, 59],
  ["03000000190e00000110000000000000", 53, 0, 60],
  ["03000000830500000160000000000000", 54, 0, 61],
  ["03000000120c0000100e000000000000", 55, 0, 62],
  ["03000000490b00004406000000000000", 56, 0, 63],
  ["03000000869800002500000000000000", 57, 0, 64],
  ["03000000a30c00002700000000000000", 58, 0, 65],
  ["03000000a30c00002800000000000000", 58, 0, 66],
  ["03000000050b00000579000000000000", 59, 0, 41],
  ["03000000050b00000679000000000000", 59, 0, 59],
  ["030000006a0e00001140000000000000", 60, 0, 67],
  ["03000000503200000110000000000000", 61, 0, 68],
  ["03000000503200000210000000000000", 62, 0, 69],
  ["03000000380800001889000000000000", 63, 0, 70],
  ["030000008a3500000102000000000000", 64, 0, 71],
  ["030000008a3500000201000000000000", 64, 0, 71],
  ["030000008a3500000302000000000000", 64, 0, 71],
  ["030000008a3500000402000000000000", 64, 0, 71],
  ["03000000e4150000103f000000000000", 65, 0, 52],
  ["03000000d6200000e557000000000000", 66, 0, 49],
  ["03000000c01100001352000000000000", 67, 0, 72],
  ["030000006f0e00003201000000000000", 68, 0, 49],
  ["03000000ad1b000001f9000000000000", 69, 0, 50],
  ["03000000d62000002a79000000000000", 70, 0, 64],
  ["03000000bc2000005250000000000000", 71, 0, 73],
  ["030000000d0500000208000000000000", 72, 0, 74],
  ["030000000d0500000308000000000000", 73, 0, 75],
  ["03000000bc2000006012000000000000", 74, 0, 46],
  ["03000000bc2000000055000000000000", 75, 0, 41],
  ["03000000790000000700000000000000", 76, 0, 76],
  ["03000000808300000300000000000000", 76, 0, 76],
  ["03000000bc2000006312000000000000", 76, 0, 46],
  ["03000000bc2000006321000000000000", 76, 0, 46],
  ["03000000bc2000006412000000000000", 76, 0, 46],
  ["03000000c01100000555000000000000", 76, 0, 46],
  ["03000000c01100000655000000000000", 76, 0, 46],
  ["030000006f0e00006401000000000000", 77, 0, 77],
  ["03000000300f00000202000000000000", 78, 0, 78],
  ["030000006b1400000209000000000000", 78, 0, 45],
  ["030000006b1400000055000000000000", 79, 0, 79],
  ["030000006b1400000103000000000000", 79, 0, 80],
  ["03000000120c0000200e000000000000", 80, 0, 81],
  ["03000000120c0000210e000000000000", 80, 0, 81],
  ["03000000120c0000f10e000000000000", 81, 0, 82],
  ["03000000120c0000310c000000000000", 82, 0, 83],
  ["03000000632500007606000000000000", 83, 0, 84],
  ["03000000d81d00000b00000000000000", 84, 0, 85],
  ["030000005a1c00002400000000000000", 85, 0, 86],
  ["030000005b1c00002400000000000000", 85, 0, 86],
  ["030000005b1c00002500000000000000", 85, 0, 86],
  ["030000006d04000042c2000000000000", 86, 0, 87],
  ["03000000e82000006058000000000000", 87, 0, 46],
  ["03000000457500000401000000000000", 88, 0, 88],
  ["030000000b0400003365000000000000", 89, 0, 89],
  ["030000004c050000c505000000000000", 90, 0, 62],
  ["03000000d814000007cd000000000000", 91, 0, 7],
  ["03000000d8140000cefa000000000000", 91, 0, 7],
  ["03000000260900008888000000000000", 92, 0, 90],
  ["030000003807000002cb000000000000", 93, 0, 91],
  ["03000000a306000022f6000000000000", 94, 0, 92],
  ["03000000f806000000a3000000000000", 95, 0, 93],
  ["030000001a1c00000001000000000000", 96, 0, 94],
  ["03000000451300000830000000000000", 97, 0, 95],
  ["03000000791d00000103000000000000", 98, 0, 96],
  ["03000000151a00006222000000000000", 99, 0, 97],
  ["030000004f040000070f000000000000", 100, 0, 98],
  ["030000004f04000012b3000000000000", 101, 0, 99],
  ["030000004f04000020b3000000000000", 102, 0, 99],
  ["03000000bd12000002e0000000000000", 103, 0, 100],
  ["03000000ff1100003133000000000000", 104, 0, 101],
  ["030000006f0e00003001000000000000", 105, 0, 49],
  ["03000000fc0400000250000000000000", 106, 0, 63],
  ["03000000bc2000000091000000000000", 107, 0, 46],
  ["030000006e0500000a20000000000000", 108, 0, 102],
  ["03000000b80500000410000000000000", 109, 0, 103],
  ["03000000b80500000610000000000000", 109, 0, 103],
  ["03000095090000010000000000000000", 110, 0, 104],
  ["0300004112000000e500000000000000", 111, 0, 105],
  ["03000041120000001050000000000000", 112, 0, 106],
  ["030000006e0500000520000000000000", 113, 0, 107],
  ["03000000250900000218000000000000", 114, 0, 108],
  ["03000000411200004450000000000000", 115, 0, 107],
  ["030000006e0500000320000000000000", 116, 0, 109],
  ["030000006e0500000e20000000000000", 117, 0, 107],
  ["030000006e0500000f20000000000000", 118, 0, 107],
  ["030000006e0500001320000000000000", 119, 0, 49],
  ["030000006e0500001020000000000000", 120, 0, 110],
  ["030000006e0500000720000000000000", 121, 0, 111],
  ["030000007d0400000640000000000000", 122, 0, 112],
  ["03000000120c0000f61c000000000000", 123, 0, 113],
  ["03000000430b00000300000000000000", 124, 0, 114],
  ["03000000062000001801000000000000", 125, 0, 115],
  ["03000000242f000000b7000000000000", 126, 0, 116],
  ["03000000101c0000181c000000000000", 127, 0, 117],
  ["030000008f0e00000f31000000000000", 128, 0, 118],
  ["03000000341a00000108000000000000", 129, 0, 119],
  ["030000006f0e00008401000000000000", 130, 0, 48],
  ["030000006f0e00008101000000000000", 131, 0, 48],
  ["030000006f0e00008001000000000000", 132, 0, 48],
  ["03000000021000000090000000000000", 133, 0, 120],
  ["0300000011040000c600000000000000", 134, 0, 121],
  ["03000000852100000201000000000000", 135, 0, 45],
  ["03000000ad1b000028f0000000000000", 136, 0, 122],
  ["03000000ad1b00002ef0000000000000", 136, 0, 123],
  ["03000000ad1b000038f0000000000000", 137, 0, 124],
  ["03005036852100000000000000000000", 138, 0, 45],
  ["03000000f806000001a3000000000000", 139, 0, 125],
  ["03000000b50700000399000000000000", 140, 0, 126],
  ["03000000b50700001302000000000000", 141, 0, 127],
  ["03000000b40400001024000000000000", 142, 0, 35],
  ["03000000151900004000000000000000", 143, 0, 128],
  ["03000000b40400001124000000000000", 143, 0, 129],
  ["03000000b40400001224000000000000", 143, 0, 130],
  ["03000000d73700001628000000000000", 144, 0, 131],
  ["0300000066f700000100000000000000", 145, 0, 110],
  ["03000000790000004618000000000000", 146, 0, 132],
  ["03000000260900002625000000000000", 147, 0, 133],
  ["03000000341a000005f7000000000000", 147, 0, 134],
  ["03000000430b00000500000000000000", 147, 0, 135],
  ["03000000790000004718000000000000", 147, 0, 136],
  ["030000008f0e00000d31000000000000", 148, 0, 49],
  ["03000000ac0500003d03000000000000", 149, 0, 137],
  ["03000000ac0500005b05000000000000", 150, 0, 138],
  ["03000000ac0500002d02000000000000", 151, 0, 35],
  ["03000000ac0500004d04000000000000", 151, 0, 137],
  ["03000000ac0500007a05000000000000", 152, 0, 139],
  ["03000000373500002210000000000000", 153, 0, 137],
  ["03000000ac0500001a06000000000000", 154, 0, 140],
  ["03000000373500000410000000000000", 155, 0, 50],
  ["03000000373500009410000000000000", 156, 0, 41],
  ["03000000373500001611000000000000", 157, 0, 41],
  ["030000004c0e00001035000000000000", 158, 0, 141],
  ["030000000d0f00001110000000000000", 159, 0, 142],
  ["0300000047530000616d000000000000", 160, 0, 95],
  ["03000000c01100000140000000000000", 161, 0, 64],
  ["03000000b62500000100000000000000", 162, 0, 143],
  ["030000008f0e00001411000000000000", 163, 0, 45],
  ["03000000120c0000a857000000000000", 164, 0, 62],
  ["030000008305000009a0000000000000", 165, 0, 95],
  ["030000008305000031b0000000000000", 166, 0, 95],
  ["03000000451300000010000000000000", 167, 0, 95],
  ["030000005c1a00003330000000000000", 168, 0, 144],
  ["03000000300f00000b01000000000000", 169, 0, 145],
  ["03000000f0250000c283000000000000", 170, 0, 138],
  ["03000000f025000021c1000000000000", 171, 0, 46],
  ["03000000f025000031c1000000000000", 171, 0, 46],
  ["03000000f0250000c383000000000000", 172, 0, 46],
  ["03000000f0250000c483000000000000", 172, 0, 46],
  ["03000000d11800000094000000000000", 173, 0, 146],
  ["030000004f04000026b3000000000000", 174, 0, 50],
  ["0300000079000000d418000000000000", 175, 0, 50],
  ["03000000c6240000025b000000000000", 176, 0, 50],
  ["030000007d0400000840000000000000", 177, 0, 147],
  ["030000007d0400000540000000000000", 178, 0, 148],
  ["03000000280400000140000000000000", 179, 0, 149],
  ["030000008f0e00000610000000000000", 180, 0, 150],
  ["03000000ac0500006b05000000000000", 181, 0, 35],
  ["03000000341a00000302000000000000", 182, 0, 49],
  ["030000008a2e0000dd10000000000000", 183, 0, 151],
  ["030000008a2e0000df10000000000000", 184, 0, 152],
  ["030000000d0f00004900000000000000", 185, 0, 49],
  ["030000001008000001e1000000000000", 186, 0, 153],
  ["030000000d0f00000c00000000000000", 187, 0, 52],
  ["03000000d81400000862000000000000", 188, 0, 154],
  ["03000000632500002605000000000000", 189, 0, 41],
  ["030000000d0f00000a00000000000000", 190, 0, 155],
  ["030000000d0f00008500000000000000", 191, 0, 49],
  ["030000000d0f00002500000000000000", 192, 0, 53],
  ["030000000d0f00002d00000000000000", 193, 0, 156],
  ["030000000d0f00005f00000000000000", 194, 0, 156],
  ["030000000d0f00005e00000000000000", 195, 0, 157],
  ["030000000d0f00008400000000000000", 196, 0, 88],
  ["030000000d0f00006201000000000000", 197, 0, 158],
  ["030000000d0f00006401000000000000", 197, 0, 159],
  ["030000000d0f00005100000000000000", 198, 0, 7],
  ["030000000d0f00008600000000000000", 199, 0, 50],
  ["030000000d0f0000ba00000000000000", 199, 0, 87],
  ["030000000d0f00008800000000000000", 200, 0, 160],
  ["030000000d0f00008700000000000000", 201, 0, 161],
  ["030000000d0f00001000000000000000", 202, 0, 7],
  ["030000000d0f00003200000000000000", 203, 0, 7],
  ["030000000d0f0000c000000000000000", 204, 0, 50],
  ["030000000d0f00000d00000000000000", 205, 0, 141],
  ["030000000d0f00003701000000000000", 206, 0, 162],
  ["030000000d0f00004000000000000000", 207, 0, 154],
  ["030000000d0f00002100000000000000", 208, 0, 7],
  ["030000000d0f00002700000000000000", 208, 0, 53],
  ["030000000d0f0000a000000000000000", 209, 0, 163],
  ["030000000d0f0000a500000000000000", 210, 0, 164],
  ["030000000d0f0000a600000000000000", 210, 0, 81],
  ["030000000d0f00000101000000000000", 211, 0, 45],
  ["030000000d0f00005400000000000000", 212, 0, 49],
  ["030000000d0f00000900000000000000", 213, 0, 49],
  ["030000000d0f00004d00000000000000", 214, 0, 49],
  ["030000000d0f00003801000000000000", 215, 0, 165],
  ["030000000d0f00009200000000000000", 216, 0, 166],
  ["030000000d0f00002301000000000000", 217, 0, 35],
  ["030000000d0f00001100000000000000", 218, 0, 167],
  ["030000000d0f00002600000000000000", 219, 0, 7],
  ["030000000d0f00004b00000000000000", 220, 0, 7],
  ["030000000d0f00006a00000000000000", 221, 0, 113],
  ["030000000d0f00006b00000000000000", 221, 0, 49],
  ["030000000d0f00008a00000000000000", 221, 0, 113],
  ["030000000d0f00008b00000000000000", 221, 0, 49],
  ["030000000d0f00006f00000000000000", 222, 0, 168],
  ["030000000d0f00007000000000000000", 222, 0, 167],
  ["030000000d0f00003d00000000000000", 223, 0, 169],
  ["030000000d0f0000ae00000000000000", 224, 0, 87],
  ["030000000d0f00008c00000000000000", 225, 0, 50],
  ["030000000d0f0000aa00000000000000", 226, 0, 7],
  ["030000000d0f0000d800000000000000", 226, 0, 170],
  ["030000000d0f00002200000000000000", 227, 0, 156],
  ["030000000d0f00005b00000000000000", 228, 0, 88],
  ["030000000d0f00005c00000000000000", 228, 0, 49],
  ["030000000d0f0000af00000000000000", 229, 0, 171],
  ["030000000d0f00001b00000000000000", 230, 0, 155],
  ["03000000ad1b000002f5000000000000", 230, 0, 172],
  ["030000000d0f00009c00000000000000", 231, 0, 113],
  ["030000000d0f0000c900000000000000", 232, 0, 45],
  ["030000000d0f00006400000000000000", 233, 0, 7],
  ["030000000d0f00001300000000000000", 234, 0, 7],
  ["030000000d0f00005500000000000000", 235, 0, 113],
  ["030000000d0f00006e00000000000000", 236, 0, 49],
  ["030000000d0f00006600000000000000", 237, 0, 64],
  ["030000000d0f00004200000000000000", 238, 0, 7],
  ["03000000ad1b000001f5000000000000", 239, 0, 52],
  ["030000000d0f0000ee00000000000000", 240, 0, 88],
  ["030000000d0f0000c100000000000000", 241, 0, 48],
  ["030000000d0f0000f600000000000000", 241, 0, 95],
  ["030000000d0f00000202000000000000", 242, 0, 173],
  ["030000000d0f00006700000000000000", 243, 0, 174],
  ["030000000d0f00009601000000000000", 244, 0, 175],
  ["030000000d0f0000dc00000000000000", 245, 0, 50],
  ["03000000242e00000b20000000000000", 246, 0, 176],
  ["03000000242e0000ff0b000000000000", 247, 0, 177],
  ["03000000790000004e95000000000000", 247, 0, 178],
  ["03000000242e00006a48000000000000", 248, 0, 179],
  ["03000000242f00000a20000000000000", 249, 0, 180],
  ["03000000242e00000a20000000000000", 250, 0, 180],
  ["03000000242e00006a38000000000000", 251, 0, 181],
  ["03000000f00300008d04000000000000", 252, 0, 182],
  ["03000000d81d00000e00000000000000", 253, 0, 183],
  ["03000000d81d00000f00000000000000", 254, 0, 184],
  ["03000000d81d00001000000000000000", 255, 0, 184],
  ["030000005c0a00000285000000000000", 256, 0, 185],
  ["03000000696400006964000000000000", 257, 0, 45],
  ["03000000511d00000230000000000000", 258, 0, 186],
  ["03000000b50700001403000000000000", 259, 0, 187],
  ["030000006f0e00002401000000000000", 260, 0, 53],
  ["03000000830500005130000000000000", 261, 0, 188],
  ["03000000ef0500000300000000000000", 262, 0, 110],
  ["03000000fd0500000230000000000000", 262, 0, 107],
  ["03000000fd0500000030000000000000", 263, 0, 189],
  ["03000000fd0500003902000000000000", 264, 0, 190],
  ["03000000fd0500002a26000000000000", 265, 0, 191],
  ["03000000fd0500002f26000000000000", 265, 0, 192],
  ["03000000fd0500005302000000000000", 266, 0, 193],
  ["03000000ac0500002c02000000000000", 267, 0, 194],
  ["03000000491900000204000000000000", 268, 0, 137],
  ["03000000491900000304000000000000", 269, 0, 195],
  ["03000000250900000017000000000000", 270, 0, 196],
  ["03000000bd12000003c0000000000000", 271, 0, 45],
  ["030000008b0100002301000000000000", 272, 0, 197],
  ["03000000ff1100004033000000000000", 273, 0, 198],
  ["03000000242f00002d00000000000000", 274, 0, 138],
  ["03000000242f00008a00000000000000", 274, 0, 199],
  ["03000000c4100000c082000000000000", 275, 0, 7],
  ["03000000828200000180000000000000", 276, 0, 200],
  ["03000000c4ac00001c80000000000000", 277, 0, 201],
  ["03000000790000000200000000000000", 278, 0, 76],
  ["03000000bd12000001e0000000000000", 279, 0, 202],
  ["030000006f0e00000103000000000000", 280, 0, 50],
  ["030000006f0e00000104000000000000", 280, 0, 50],
  ["030000008f0e00001300000000000000", 280, 0, 203],
  ["030000006d040000d1ca000000000000", 281, 0, 45],
  ["030000006d040000d2ca000000000000", 282, 0, 49],
  ["030000006d04000016c2000000000000", 283, 0, 45],
  ["030000006d0400001dc2000000000000", 284, 0, 50],
  ["030000006d04000018c2000000000000", 285, 0, 45],
  ["030000006d0400001ec2000000000000", 285, 0, 87],
  ["030000006d04000019c2000000000000", 286, 0, 45],
  ["030000006d0400001fc2000000000000", 286, 0, 87],
  ["030000006d0400001ac2000000000000", 287, 0, 148],
  ["030000006d04000009c2000000000000", 288, 0, 204],
  ["030000006d0400000bc2000000000000", 289, 0, 205],
  ["030000006d04000011c2000000000000", 290, 0, 206],
  ["030000006d0400000ac2000000000000", 291, 0, 207],
  ["03000000380700005645000000000000", 292, 0, 50],
  ["030000004e3700001101000000000000", 293, 0, 208],
  ["03000000222200006000000000000000", 294, 0, 209],
  ["03000000380700008031000000000000", 295, 0, 62],
  ["03000000380700003888000000000000", 296, 0, 156],
  ["03000000380700008532000000000000", 297, 0, 156],
  ["03000000380700006352000000000000", 298, 0, 7],
  ["03000000380700006652000000000000", 298, 0, 210],
  ["03000000380700005032000000000000", 299, 0, 49],
  ["03000000380700005082000000000000", 300, 0, 64],
  ["030000003807000038b7000000000000", 301, 0, 124],
  ["03000000380700006252000000000000", 302, 0, 210],
  ["03000000380700008232000000000000", 303, 0, 211],
  ["03000000380700008731000000000000", 304, 0, 211],
  ["030000003807000056a8000000000000", 305, 0, 49],
  ["03000000380700001888000000000000", 306, 0, 212],
  ["03000000380700008081000000000000", 307, 0, 213],
  ["03000000380700001847000000000000", 308, 0, 124],
  ["03000000380700008034000000000000", 309, 0, 156],
  ["03000000380700008134000000000000", 309, 0, 214],
  ["03000000380700008084000000000000", 310, 0, 157],
  ["03000000380700008184000000000000", 310, 0, 215],
  ["03000000380700008433000000000000", 311, 0, 49],
  ["03000000380700008483000000000000", 312, 0, 64],
  ["030000002a0600001024000000000000", 313, 0, 216],
  ["030000009f000000adbb000000000000", 314, 0, 217],
  ["03000000250900000128000000000000", 315, 0, 218],
  ["03000000242f00003700000000000000", 316, 0, 53],
  ["03000000790000003018000000000000", 317, 0, 219],
  ["03000000242f00003900000000000000", 318, 0, 7],
  ["03000000790000004318000000000000", 319, 0, 220],
  ["03000000790000004418000000000000", 320, 0, 221],
  ["03000000242f00007300000000000000", 321, 0, 199],
  ["0300000079000000d218000000000000", 321, 0, 138],
  ["03000000d620000010a7000000000000", 321, 0, 49],
  ["03000000242f0000f400000000000000", 322, 0, 222],
  ["03000000242f0000f500000000000000", 322, 0, 223],
  ["03000000790000007918000000000000", 322, 0, 224],
  ["030000008f0e00001330000000000000", 322, 0, 225],
  ["030000008f0e00001030000000000000", 323, 0, 226],
  ["0300000025090000e803000000000000", 324, 0, 227],
  ["03000000790000000318000000000000", 325, 0, 228],
  ["03000000790000000018000000000000", 326, 0, 45],
  ["03000000790000002418000000000000", 327, 0, 229],
  ["0300000079000000ae18000000000000", 327, 0, 230],
  ["03000000c0160000990a000000000000", 327, 0, 231],
  ["030000005e0400002800000000000000", 328, 0, 232],
  ["030000005e0400000300000000000000", 329, 0, 233],
  ["030000005e0400000700000000000000", 329, 0, 63],
  ["030000005e0400000e00000000000000", 330, 0, 234],
  ["030000005e0400002700000000000000", 331, 0, 235],
  ["03000000280d00000202000000000000", 332, 0, 236],
  ["03000000ad1b000023f0000000000000", 333, 0, 237],
  ["03000000ad1b00003ef0000000000000", 334, 0, 124],
  ["03000000380700006382000000000000", 335, 0, 49],
  ["030000004523000015e0000000000000", 336, 0, 238],
  ["03000000491900000904000000000000", 336, 0, 239],
  ["03000000ffff00000000000000000000", 337, 0, 240],
  ["03000000d6200000e589000000000000", 338, 0, 241],
  ["03000000d62000007162000000000000", 339, 0, 241],
  ["03000000d6200000ad0d000000000000", 339, 0, 87],
  ["03000000c62400002a89000000000000", 340, 0, 140],
  ["03000000c62400002b89000000000000", 340, 0, 41],
  ["03000000c62400001a89000000000000", 341, 0, 41],
  ["03000000c62400001b89000000000000", 341, 0, 41],
  ["03000000250900006688000000000000", 342, 0, 108],
  ["03000000091200004488000000000000", 343, 0, 242],
  ["03000000f70600000100000000000000", 344, 0, 243],
  ["03000000c9110000f055000000000000", 345, 0, 95],
  ["03000000c21100000791000000000000", 346, 0, 46],
  ["030000006b140000010c000000000000", 347, 0, 79],
  ["030000006b1400001106000000000000", 348, 0, 164],
  ["0300000085320000170d000000000000", 349, 0, 64],
  ["0300000085320000190d000000000000", 349, 0, 64],
  ["030000006b140000100d000000000000", 350, 0, 81],
  ["030000006b140000080d000000000000", 351, 0, 45],
  ["03000000bd12000001c0000000000000", 352, 0, 244],
  ["03000000eb0300000000000000000000", 353, 0, 245],
  ["0300000038070000efbe000000000000", 354, 0, 51],
  ["0300000092120000474e000000000000", 355, 0, 246],
  ["03000000921200004b46000000000000", 356, 0, 247],
  ["03000000000f00000100000000000000", 357, 0, 248],
  ["03000000921200004346000000000000", 357, 0, 249],
  ["03000000790000004518000000000000", 358, 0, 132],
  ["030000001008000001e5000000000000", 359, 0, 250],
  ["03000000050b00000045000000000000", 360, 0, 251],
  ["03000000152000000182000000000000", 361, 0, 252],
  ["03000000ec110000e1a7000000000000", 362, 0, 95],
  ["030000007e0500006920000000000000", 363, 0, 253],
  ["030000007e0500000620000000000000", 364, 0, 254],
  ["030000007e0500000720000000000000", 365, 0, 255],
  ["030000007e0500000920000000000000", 366, 0, 238],
  ["030000007e0500007320000000000000", 367, 0, 256],
  ["030000007e0500001920000000000000", 368, 0, 257],
  ["030000007e0500001720000000000000", 369, 0, 258],
  ["03000000550900001472000000000000", 370, 0, 259],
  ["03000000550900001072000000000000", 371, 0, 260],
  ["030000005509000000b4000000000000", 372, 0, 261],
  ["030000004b120000014d000000000000", 373, 0, 262],
  ["03000000d62000001d57000000000000", 374, 0, 49],
  ["03000000120c00000288000000000000", 375, 0, 141],
  ["03000000791d00000900000000000000", 376, 0, 142],
  ["03000000782300000a10000000000000", 377, 0, 263],
  ["030000000d0f00000401000000000000", 378, 0, 87],
  ["030000008916000001fd000000000000", 379, 0, 264],
  ["030000008916000000fd000000000000", 380, 0, 50],
  ["03000000d62000006d57000000000000", 381, 0, 49],
  ["030000006b14000001a1000000000000", 382, 0, 265],
  ["0300000009120000072f000000000000", 383, 0, 266],
  ["03000000362800000100000000000000", 384, 0, 267],
  ["03000000120c0000f60e000000000000", 385, 0, 268],
  ["03000000790000002201000000000000", 386, 0, 46],
  ["03000000f51000008f01000000000000", 387, 0, 238],
  ["030000006f0e00008501000000000000", 388, 0, 269],
  ["030000006f0e00000901000000000000", 389, 0, 53],
  ["030000006f0e00008901000000000000", 390, 0, 49],
  ["030000008f0e00004100000000000000", 391, 0, 270],
  ["03000000d620000020a7000000000000", 392, 0, 271],
  ["03000000d620000011a7000000000000", 393, 0, 48],
  ["03000000dd62000015a7000000000000", 394, 0, 48],
  ["03000000d620000012a7000000000000", 395, 0, 48],
  ["03000000dd62000016a7000000000000", 396, 0, 48],
  ["03000000d620000013a7000000000000", 397, 0, 48],
  ["03000000d62000002640000000000000", 398, 0, 41],
  ["03000000d62000003340000000000000", 399, 0, 41],
  ["03000000d62000006dca000000000000", 400, 0, 49],
  ["0300000062060000d570000000000000", 401, 0, 272],
  ["03000000d620000014a7000000000000", 402, 0, 48],
  ["030000006d04000084ca000000000000", 403, 0, 273],
  ["03000000d62000009557000000000000", 404, 0, 49],
  ["03000000c62400001a53000000000000", 405, 0, 52],
  ["03000000d62000009f31000000000000", 406, 0, 49],
  ["03000000d6200000c757000000000000", 406, 0, 49],
  ["03000000120c0000110e000000000000", 407, 0, 62],
  ["03000000100800000100000000000000", 408, 0, 202],
  ["030000008f0e00007530000000000000", 408, 0, 274],
  ["03000000100800000300000000000000", 409, 0, 275],
  ["03000000250900000088000000000000", 409, 0, 108],
  ["03000000250900006888000000000000", 409, 0, 276],
  ["03000000250900008888000000000000", 409, 0, 108],
  ["030000006b1400000303000000000000", 409, 0, 79],
  ["030000009d0d00001330000000000000", 409, 0, 277],
  ["03000000120a00000100000000000000", 410, 0, 35],
  ["03000000120c00001307000000000000", 410, 0, 62],
  ["03000000120c00001cf1000000000000", 410, 0, 62],
  ["03000000120c0000f90e000000000000", 410, 0, 62],
  ["03000000250900000118000000000000", 410, 0, 108],
  ["03000000250900000500000000000000", 410, 0, 278],
  ["030000004c0500006802000000000000", 410, 0, 279],
  ["030000004f1f00000800000000000000", 410, 0, 219],
  ["03000000632500007505000000000000", 410, 0, 138],
  ["03000000888800000803000000000000", 410, 0, 280],
  ["03000000888800000804000000000000", 410, 0, 281],
  ["030000008f0e00000300000000000000", 410, 0, 282],
  ["030000008f0e00001431000000000000", 410, 0, 49],
  ["03000000ba2200002010000000000000", 410, 0, 283],
  ["03000000120c00000807000000000000", 411, 0, 64],
  ["03000000120c0000111e000000000000", 411, 0, 64],
  ["03000000120c0000121e000000000000", 411, 0, 64],
  ["03000000120c0000130e000000000000", 411, 0, 64],
  ["03000000120c0000150e000000000000", 411, 0, 64],
  ["03000000120c0000180e000000000000", 411, 0, 64],
  ["03000000120c0000181e000000000000", 411, 0, 64],
  ["03000000120c0000191e000000000000", 411, 0, 64],
  ["03000000120c00001e0e000000000000", 411, 0, 64],
  ["03000000120c0000a957000000000000", 411, 0, 64],
  ["03000000120c0000aa57000000000000", 411, 0, 64],
  ["03000000120c0000f21c000000000000", 411, 0, 64],
  ["03000000120c0000f31c000000000000", 411, 0, 64],
  ["03000000120c0000f41c000000000000", 411, 0, 64],
  ["03000000120c0000f51c000000000000", 411, 0, 64],
  ["03000000120c0000f70e000000000000", 411, 0, 64],
  ["03000000120e0000120c000000000000", 411, 0, 64],
  ["03000000160e0000120c000000000000", 411, 0, 64],
  ["030000001a1e0000120c000000000000", 411, 0, 64],
  ["030000004c050000a00b000000000000", 411, 0, 64],
  ["030000004c050000c405000000000000", 411, 0, 64],
  ["030000004c050000cc09000000000000", 411, 0, 64],
  ["030000004c0500005f0e000000000000", 412, 0, 284],
  ["030000004c050000e60c000000000000", 413, 0, 284],
  ["030000004c050000f20d000000000000", 413, 0, 284],
  ["03000000830500005020000000000000", 414, 0, 285],
  ["03000000300f00000111000000000000", 415, 0, 62],
  ["03000000300f00000211000000000000", 416, 0, 286],
  ["03000000300f00000011000000000000", 417, 0, 287],
  ["03000000300f00001611000000000000", 418, 0, 288],
  ["03000000222c00000025000000000000", 419, 0, 113],
  ["03000000222c00000020000000000000", 420, 0, 289],
  ["03000000300f00001211000000000000", 421, 0, 7],
  ["03000000300f00001210000000000000", 422, 0, 290],
  ["03000000341a00000104000000000000", 423, 0, 291],
  ["03000000222c00000223000000000000", 424, 0, 49],
  ["03000000222c00000023000000000000", 425, 0, 292],
  ["030000008a2400006682000000000000", 426, 0, 293],
  ["03000000086700006626000000000000", 427, 0, 282],
  ["03000000ff1100004733000000000000", 428, 0, 294],
  ["030000009b2800002300000000000000", 429, 0, 295],
  ["030000009b2800006900000000000000", 429, 0, 295],
  ["030000009b2800000800000000000000", 430, 0, 296],
  ["030000009b280000d000000000000000", 430, 0, 297],
  ["030000009b2800006200000000000000", 431, 0, 298],
  ["030000009b2800003200000000000000", 432, 0, 299],
  ["030000009b2800006000000000000000", 432, 0, 299],
  ["030000009b2800001800000000000000", 433, 0, 300],
  ["030000009b2800003c00000000000000", 434, 0, 301],
  ["030000009b2800006100000000000000", 434, 0, 301],
  ["030000009b2800006300000000000000", 434, 0, 301],
  ["030000009b2800006400000000000000", 434, 0, 301],
  ["030000009b2800000200000000000000", 435, 0, 302],
  ["030000009b2800004400000000000000", 436, 0, 303],
  ["030000009b2800004300000000000000", 437, 0, 304],
  ["030000009b2800000500000000000000", 438, 0, 305],
  ["030000009b2800000300000000000000", 439, 0, 306],
  ["030000009b2800002600000000000000", 439, 0, 307],
  ["030000009b2800002e00000000000000", 439, 0, 307],
  ["030000009b2800002f00000000000000", 439, 0, 307],
  ["030000009b2800005600000000000000", 439, 0, 308],
  ["030000009b2800005700000000000000", 439, 0, 308],
  ["030000009b2800001e00000000000000", 440, 0, 309],
  ["030000009b2800002b00000000000000", 441, 0, 310],
  ["030000009b2800002c00000000000000", 441, 0, 310],
  ["030000009b2800008000000000000000", 441, 0, 310],
  ["03000000790000008f18000000000000", 442, 0, 311],
  ["0300000032150000a602000000000000", 443, 0, 312],
  ["03000000321500000003000000000000", 444, 0, 313],
  ["03000000f8270000bf0b000000000000", 445, 0, 314],
  ["03000000321500000204000000000000", 446, 0, 49],
  ["03000000321500000104000000000000", 447, 0, 64],
  ["03000000321500000010000000000000", 448, 0, 62],
  ["03000000321500000507000000000000", 449, 0, 137],
  ["03000000321500000707000000000000", 449, 0, 137],
  ["03000000321500000710000000000000", 450, 0, 62],
  ["03000000321500000a10000000000000", 450, 0, 45],
  ["03000000321500000410000000000000", 451, 0, 62],
  ["03000000321500000910000000000000", 451, 0, 62],
  ["03000000321500000011000000000000", 452, 0, 64],
  ["03000000321500000009000000000000", 453, 0, 315],
  ["03000000921200004547000000000000", 454, 0, 316],
  ["03000000790000001100000000000000", 455, 0, 317],
  ["03000000830500006020000000000000", 455, 0, 318],
  ["03000000632500007805000000000000", 456, 0, 319],
  ["03000000790000001600000000000000", 456, 0, 320],
  ["0300000003040000c197000000000000", 457, 0, 321],
  ["03000000600e00001011000000000000", 458, 0, 322],
  ["03000000602500007005000000000000", 458, 0, 322],
  ["03000000bd12000013d0000000000000", 459, 0, 323],
  ["03000000bd12000015d0000000000000", 460, 0, 324],
  ["03000000341200000400000000000000", 461, 0, 325],
  ["0300000000f000000300000000000000", 462, 0, 326],
  ["0300000000f00000f100000000000000", 463, 0, 326],
  ["03000000830500000960000000000000", 464, 0, 327],
  ["030000006b140000010d000000000000", 465, 0, 113],
  ["030000006b140000020d000000000000", 466, 0, 113],
  ["030000006b140000130d000000000000", 467, 0, 113],
  ["030000006f0e00001f01000000000000", 468, 0, 51],
  ["030000006f0e00004601000000000000", 468, 0, 50],
  ["03000000c6240000fefa000000000000", 469, 0, 328],
  ["030000006f0e00008701000000000000", 470, 0, 48],
  ["030000006f0e00001e01000000000000", 471, 0, 49],
  ["030000006f0e00002801000000000000", 471, 0, 49],
  ["030000006f0e00002f01000000000000", 471, 0, 49],
  ["03000000830500000052000000000000", 472, 0, 329],
  ["030000008305000000a0000000000000", 473, 0, 330],
  ["03000000830500007030000000000000", 474, 0, 331],
  ["03000000050b0000e318000000000000", 475, 0, 332],
  ["03000000050b0000e518000000000000", 475, 0, 332],
  ["03000000050b00005819000000000000", 476, 0, 332],
  ["03000000050b0000181a000000000000", 477, 0, 332],
  ["03000000050b00001a1a000000000000", 477, 0, 332],
  ["03000000050b00001c1a000000000000", 477, 0, 332],
  ["030000004f04000001d0000000000000", 478, 0, 99],
  ["030000000d0f0000ad00000000000000", 479, 0, 333],
  ["030000008916000000fe000000000000", 480, 0, 50],
  ["03000000c6240000045d000000000000", 480, 0, 50],
  ["030000006f0e00001311000000000000", 481, 0, 334],
  ["03000000a30600001af5000000000000", 482, 0, 335],
  ["03000000a306000023f6000000000000", 482, 0, 336],
  ["03000000300f00001201000000000000", 483, 0, 337],
  ["03000000a30600000701000000000000", 484, 0, 338],
  ["03000000a30600000cff000000000000", 485, 0, 339],
  ["03000000a30600000d5f000000000000", 486, 0, 340],
  ["03000000a30600000dff000000000000", 486, 0, 341],
  ["03000000a30600000c04000000000000", 487, 0, 342],
  ["03000000a306000018f5000000000000", 488, 0, 335],
  ["03000000300f00001001000000000000", 489, 0, 337],
  ["03000000a30600000901000000000000", 490, 0, 343],
  ["03000000a30600000b04000000000000", 491, 0, 344],
  ["03000000a30600002106000000000000", 492, 0, 336],
  ["03000000a306000020f6000000000000", 493, 0, 336],
  ["03000000300f00001101000000000000", 494, 0, 345],
  ["03000000e804000000a0000000000000", 495, 0, 346],
  ["03000000bd12000010d1000000000000", 496, 0, 347],
  ["03000000c01100000252000000000000", 497, 0, 63],
  ["03000000c01100004350000000000000", 498, 0, 348],
  ["03000000411200004550000000000000", 499, 0, 349],
  ["03000000c01100004150000000000000", 499, 0, 99],
  ["03000000c01100004450000000000000", 500, 0, 350],
  ["03000000730700000401000000000000", 501, 0, 249],
  ["030000009d0d00001130000000000000", 502, 0, 277],
  ["03000000830500006120000000000000", 503, 0, 351],
  ["03000000630600000201000000000000", 504, 0, 352],
  ["03000000c01100000051000000000000", 505, 0, 35],
  ["030000004f04000028b3000000000000", 506, 0, 7],
  ["03000000952e00002577000000000000", 507, 0, 64],
  ["03000000a30c00002500000000000000", 508, 0, 353],
  ["03000000a30c00002400000000000000", 509, 0, 354],
  ["03000000d804000086e6000000000000", 510, 0, 355],
  ["0300000000050000289b000000000000", 511, 0, 305],
  ["0300000000f000000800000000000000", 512, 0, 356],
  ["03000000730700000601000000000000", 512, 0, 357],
  ["03000000b40400000a01000000000000", 512, 0, 358],
  ["030000003b07000004a1000000000000", 513, 0, 359],
  ["03000000632500002705000000000000", 514, 0, 360],
  ["03000000f82100001900000000000000", 515, 0, 361],
  ["03000000120c00001c1e000000000000", 516, 0, 64],
  ["03000000140300000918000000000000", 517, 0, 362],
  ["0300000081170000960a000000000000", 517, 0, 363],
  ["03000000811700009d0a000000000000", 517, 0, 306],
  ["030000008b2800000300000000000000", 517, 0, 306],
  ["03000000921200004653000000000000", 517, 0, 321],
  ["030000008f0e00000910000000000000", 518, 0, 100],
  ["03000000317300000100000000000000", 519, 0, 35],
  ["03000000666600006706000000000000", 520, 0, 364],
  ["03000000d9040000160f000000000000", 520, 0, 202],
  ["03000000e30500009605000000000000", 520, 0, 108],
  ["03000000fe1400002a23000000000000", 520, 0, 365],
  ["030000004c050000da0c000000000000", 521, 0, 366],
  ["03000000632500002306000000000000", 522, 0, 367],
  ["03000000f0250000c183000000000000", 522, 0, 49],
  ["03000000ff000000cb01000000000000", 523, 0, 368],
  ["030000004c0500003713000000000000", 524, 0, 369],
  ["03000000341a00000208000000000000", 525, 0, 370],
  ["03000000341a00000908000000000000", 526, 0, 95],
  ["03000000380700001722000000000000", 527, 0, 347],
  ["030000008f0e00000800000000000000", 528, 0, 46],
  ["03000000c01100000591000000000000", 529, 0, 46],
  ["03000000de280000fc11000000000000", 530, 0, 174],
  ["03000000de280000ff11000000000000", 530, 0, 261],
  ["03000000120c0000160e000000000000", 531, 0, 64],
  ["03000000110100001914000000000000", 532, 0, 371],
  ["03000000381000001214000000000000", 533, 0, 372],
  ["03000000381000004114000000000000", 534, 0, 373],
  ["03000000110100003114000000000000", 535, 0, 137],
  ["03000000381000003014000000000000", 535, 0, 374],
  ["03000000381000003114000000000000", 535, 0, 374],
  ["03000000381000001814000000000000", 536, 0, 375],
  ["03000000380700003847000000000000", 537, 0, 376],
  ["030000001f08000001e4000000000000", 538, 0, 324],
  ["03000000790000000418000000000000", 538, 0, 377],
  ["03000000341200001300000000000000", 539, 0, 378],
  ["03000000457500002211000000000000", 540, 0, 49],
  ["030000004f0400000ab1000000000000", 541, 0, 379],
  ["030000000d0f00007b00000000000000", 542, 0, 7],
  ["03000000e40a00000307000000000000", 543, 0, 380],
  ["03000000e40a00000207000000000000", 544, 0, 381],
  ["03000000d814000001a0000000000000", 545, 0, 45],
  ["03000000fa1900000706000000000000", 546, 0, 46],
  ["03000000b50700001203000000000000", 547, 0, 337],
  ["03000000ba2200000701000000000000", 548, 0, 382],
  ["03000000e00000000e41000000000000", 549, 0, 383],
  ["03000000c61100001000000000000000", 550, 0, 384],
  ["03000000790000001c18000000000000", 551, 0, 140],
  ["03000000790000002601000000000000", 551, 0, 282],
  ["03000000591c00002400000000000000", 552, 0, 385],
  ["03000000591c00002600000000000000", 553, 0, 386],
  ["030000004f04000015b3000000000000", 554, 0, 99],
  ["030000004f04000023b3000000000000", 555, 0, 7],
  ["030000004f0400000ed0000000000000", 556, 0, 113],
  ["030000004f04000000b3000000000000", 557, 0, 387],
  ["030000004f04000004b3000000000000", 557, 0, 99],
  ["030000004f04000003d0000000000000", 558, 0, 388],
  ["030000004f04000008d0000000000000", 558, 0, 389],
  ["030000004f04000009d0000000000000", 558, 0, 45],
  ["03000000011000000200000000000000", 559, 0, 41],
  ["030000006d04000088ca000000000000", 560, 0, 273],
  ["03000000666600000288000000000000", 561, 0, 97],
  ["03000000666600000488000000000000", 561, 0, 97],
  ["030000004f04000007d0000000000000", 562, 0, 49],
  ["03000000571d00002100000000000000", 563, 0, 390],
  ["03000000571d00002000000000000000", 564, 0, 391],
  ["03000000d62000006000000000000000", 565, 0, 49],
  ["03000000c01100000055000000000000", 566, 0, 46],
  ["03000000d60600002a00000000000000", 567, 0, 392],
  ["030000005f140000c501000000000000", 568, 0, 138],
  ["03000000b80500000210000000000000", 568, 0, 138],
  ["030000005f1400002a01000000000000", 569, 0, 392],
  ["03000000580400000a10000000000000", 570, 0, 393],
  ["030000004f04000087b6000000000000", 571, 0, 394],
  ["03000000411200000450000000000000", 572, 0, 395],
  ["03000000d90400000200000000000000", 573, 0, 202],
  ["03000000151900005678000000000000", 574, 0, 137],
  ["03000000101c0000171c000000000000", 575, 0, 46],
  ["030000000b0400003065000000000000", 576, 0, 282],
  ["03000000242f00006e00000000000000", 576, 0, 396],
  ["03000000300f00000701000000000000", 576, 0, 145],
  ["03000000341a00002308000000000000", 576, 0, 79],
  ["03000000666600000188000000000000", 576, 0, 108],
  ["030000006b1400000203000000000000", 576, 0, 79],
  ["03000000790000000a00000000000000", 576, 0, 76],
  ["03000000b404000081c6000000000000", 576, 0, 282],
  ["03000000b50700001503000000000000", 576, 0, 397],
  ["03000000bd12000012d0000000000000", 576, 0, 121],
  ["03000000ff1100004133000000000000", 576, 0, 275],
  ["03000000632500002305000000000000", 577, 0, 46],
  ["03000000882800000305000000000000", 578, 0, 398],
  ["03000000790000001a18000000000000", 579, 0, 49],
  ["03000000790000001b18000000000000", 579, 0, 88],
  ["030000006f0e00000302000000000000", 580, 0, 161],
  ["030000006f0e00000702000000000000", 580, 0, 399],
  ["0300000034120000adbe000000000000", 581, 0, 400],
  ["03000000d23800001010000000000000", 582, 0, 401],
  ["03000000d23800001210000000000000", 582, 0, 401],
  ["03000000120c0000ab57000000000000", 583, 0, 62],
  ["030000007e0500003003000000000000", 584, 0, 402],
  ["0300000032150000030a000000000000", 585, 0, 50],
  ["0300000032150000140a000000000000", 586, 0, 50],
  ["030000002e160000efbe000000000000", 587, 0, 403],
  ["03000000380700001647000000000000", 587, 0, 50],
  ["03000000380700002045000000000000", 587, 0, 7],
  ["03000000380700002644000000000000", 587, 0, 404],
  ["03000000380700002647000000000000", 587, 0, 52],
  ["030000003807000026b7000000000000", 587, 0, 50],
  ["03000000380700003647000000000000", 587, 0, 405],
  ["030000005e0400001907000000000000", 587, 0, 50],
  ["030000005e0400008e02000000000000", 587, 0, 261],
  ["030000005e0400009102000000000000", 587, 0, 50],
  ["03000000ad1b000000fd000000000000", 587, 0, 52],
  ["03000000ad1b000001fd000000000000", 587, 0, 406],
  ["03000000ad1b000016f0000000000000", 587, 0, 50],
  ["03000000ad1b00008e02000000000000", 587, 0, 51],
  ["03000000c62400000053000000000000", 587, 0, 52],
  ["03000000c6240000fdfa000000000000", 587, 0, 87],
  ["03000000380700002847000000000000", 588, 0, 122],
  ["030000005e040000a102000000000000", 589, 0, 261],
  ["030000005e0400000a0b000000000000", 590, 0, 261],
  ["03000000120c00000a88000000000000", 591, 0, 407],
  ["03000000120c00001088000000000000", 591, 0, 408],
  ["030000002a0600002000000000000000", 591, 0, 409],
  ["03000000380700001645000000000000", 591, 0, 273],
  ["03000000380700002645000000000000", 591, 0, 52],
  ["03000000380700003645000000000000", 591, 0, 273],
  ["03000000380700008645000000000000", 591, 0, 50],
  ["030000005e0400000202000000000000", 591, 0, 273],
  ["030000005e0400008502000000000000", 591, 0, 87],
  ["030000005e0400008702000000000000", 591, 0, 410],
  ["030000005e0400008902000000000000", 591, 0, 411],
  ["030000005e0400000c0b000000000000", 592, 0, 50],
  ["030000005e040000d102000000000000", 592, 0, 50],
  ["030000005e040000dd02000000000000", 592, 0, 50],
  ["030000005e040000e002000000000000", 592, 0, 50],
  ["030000005e040000e302000000000000", 592, 0, 50],
  ["030000005e040000ea02000000000000", 592, 0, 261],
  ["030000005e040000fd02000000000000", 592, 0, 50],
  ["030000005e040000ff02000000000000", 592, 0, 374],
  ["030000006f0e0000a802000000000000", 592, 0, 50],
  ["030000006f0e0000c802000000000000", 592, 0, 174],
  ["03000000c62400003a54000000000000", 592, 0, 50],
  ["030000005e040000130b000000000000", 593, 0, 374],
  ["03000000341a00000608000000000000", 594, 0, 79],
  ["03000000450c00002043000000000000", 595, 0, 95],
  ["030000006f0e00000300000000000000", 596, 0, 412],
  ["03000000e0ff00000201000000000000", 597, 0, 413],
  ["03000000172700004431000000000000", 598, 0, 414],
  ["03000000172700003350000000000000", 599, 0, 415],
  ["03000000bc2000005060000000000000", 599, 0, 416],
  ["03000000c0160000e105000000000000", 600, 0, 219],
  ["030000007d0400000340000000000000", 601, 0, 417],
  ["030000002c3600000100000000000000", 602, 0, 418],
  ["03000000790000004f18000000000000", 603, 0, 41],
  ["03000000073500000400000000000000", 604, 0, 167],
  ["03000000120c00000500000000000000", 605, 0, 419],
  ["03000000120c0000101e000000000000", 606, 0, 113],
  ["030000008f0e00000300000009010000", 607, 1, 46],
  ["03000000c82d00001930000000000000", 3, 1, 420],
  ["03000000c82d00001930000000020000", 3, 1, 420],
  ["03000000c82d00001930000001000000", 3, 1, 420],
  ["03000000c82d00000031000001000000", 4, 1, 367],
  ["03000000c82d00000531000000020000", 5, 1, 421],
  ["03000000c82d00000951000000010000", 6, 1, 422],
  ["03000000c82d00000090000001000000", 10, 1, 423],
  ["03000000c82d00001038000000010000", 10, 1, 424],
  ["03000000c82d00006a28000000010000", 11, 1, 11],
  ["03000000c82d00001251000000010000", 12, 1, 425],
  ["03000000c82d00001251000000020000", 12, 1, 425],
  ["03000000c82d00001151000000010000", 13, 1, 425],
  ["03000000c82d00001151000000020000", 13, 1, 425],
  ["03000000a30c00002400000006020000", 14, 1, 426],
  ["03000000c82d00000151000000010000", 14, 1, 427],
  ["03000000c82d00000650000001000000", 14, 1, 428],
  ["03000000c82d00005106000000010000", 14, 1, 429],
  ["03000000c82d00002090000000010000", 15, 1, 430],
  ["03000000c82d00002090000000020000", 15, 1, 430],
  ["03000000c82d00000451000000010000", 16, 1, 422],
  ["03000000c82d00001590000001000000", 18, 1, 431],
  ["03000000c82d00006528000000010000", 18, 1, 432],
  ["03000000c82d00006928000000010000", 19, 1, 433],
  ["03000000c82d00002590000000010000", 20, 1, 434],
  ["03000000c82d00002590000001000000", 20, 1, 435],
  ["03000000c82d00002690000000010000", 20, 1, 436],
  ["030000003512000012ab000001000000", 21, 1, 32],
  ["03000000c82d000012ab000001000000", 21, 1, 437],
  ["03000000c82d00002028000000010000", 21, 1, 437],
  ["03000000022000000090000001000000", 22, 1, 30],
  ["03000000203800000900000000010000", 22, 1, 30],
  ["03000000c82d00000190000001000000", 22, 1, 30],
  ["03000000c82d00000751000000010000", 23, 1, 438],
  ["03000000c82d00000851000000010000", 23, 1, 439],
  ["03000000c82d00000660000000010000", 24, 1, 425],
  ["03000000c82d00000660000000020000", 24, 1, 425],
  ["03000000c82d00000960000000010000", 25, 1, 440],
  ["03000000c82d00000131000001000000", 26, 1, 31],
  ["03000000c82d00000231000001000000", 26, 1, 31],
  ["03000000c82d00000331000001000000", 26, 1, 31],
  ["03000000c82d00000431000001000000", 26, 1, 31],
  ["03000000c82d00002867000000010000", 27, 1, 441],
  ["03000000c82d00003028000000010000", 608, 1, 32],
  ["03000000102800000900000000000000", 609, 1, 32],
  ["03000000c82d00000351000000010000", 31, 1, 43],
  ["03000000c82d00001290000001000000", 31, 1, 32],
  ["03000000c82d00004028000000010000", 31, 1, 32],
  ["03000000c82d00000160000001000000", 32, 1, 30],
  ["03000000c82d00000161000000010000", 32, 1, 31],
  ["03000000c82d00000260000001000000", 33, 1, 31],
  ["03000000c82d00000261000000010000", 33, 1, 31],
  ["030000003512000020ab000001000000", 610, 1, 32],
  ["030000003512000020ab000010010000", 610, 1, 32],
  ["03000000c82d00001130000000020000", 34, 1, 442],
  ["03000000c82d00001230000000010000", 34, 1, 443],
  ["03000000c82d00001330000000020000", 34, 1, 38],
  ["03000000c82d00001330000001000000", 34, 1, 38],
  ["03000000c82d00001b30000001000000", 36, 1, 444],
  ["03000000c82d00001d30000001000000", 36, 1, 444],
  ["03000000c82d00001530000001000000", 37, 1, 445],
  ["03000000c82d00001630000001000000", 37, 1, 446],
  ["03000000c82d00001730000001000000", 37, 1, 447],
  ["03000000a00500003232000008010000", 39, 1, 437],
  ["03000000a00500003232000009010000", 39, 1, 437],
  ["03000000c82d00001890000001000000", 40, 1, 32],
  ["03000000c82d00003032000000010000", 40, 1, 448],
  ["03000000491900001904000001010000", 50, 1, 55],
  ["03000000710100001904000000010000", 50, 1, 449],
  ["0300000008100000e501000019040000", 611, 1, 450],
  ["03000000373500004610000001000000", 52, 1, 451],
  ["03000000a30c00002700000003030000", 58, 1, 65],
  ["03000000a30c00002800000003030000", 58, 1, 66],
  ["03000000050b00000045000031000000", 612, 1, 452],
  ["03000000050b00000579000000010000", 59, 1, 453],
  ["03000000050b00000679000000010000", 59, 1, 454],
  ["030000006a0e00001140000001000000", 60, 1, 67],
  ["03000000503200000110000045010000", 613, 1, 455],
  ["03000000503200000110000047010000", 61, 1, 455],
  ["03000000503200000210000047010000", 62, 1, 456],
  ["03000000e30500008106000000010000", 614, 1, 457],
  ["030000008a3500000102000000010000", 64, 1, 458],
  ["030000008a3500000201000000010000", 64, 1, 446],
  ["030000008a3500000202000000010000", 64, 1, 458],
  ["030000008a3500000402000000010000", 64, 1, 446],
  ["030000008a3500000302000000010000", 615, 1, 458],
  ["03000000c62400001a89000000010000", 616, 1, 459],
  ["03000000c62400001b89000000010000", 616, 1, 446],
  ["03000000d62000002a79000000010000", 70, 1, 64],
  ["03000000120c0000200e000000010000", 80, 1, 64],
  ["03000000120c0000210e000000010000", 80, 1, 81],
  ["03000000632500002705000026010000", 83, 1, 460],
  ["030000008305000031b0000000000000", 87, 1, 45],
  ["03000000501d00009e61000001000000", 617, 1, 461],
  ["03000000d8140000cecf000000000000", 91, 1, 166],
  ["03000000260900008888000088020000", 92, 1, 462],
  ["03000000a306000022f6000001030000", 618, 1, 463],
  ["03000000791d00000103000009010000", 619, 1, 464],
  ["030000006e0500000720000010020000", 620, 1, 111],
  ["030000006f0e00008401000003010000", 130, 1, 465],
  ["03000000151900004000000001000000", 143, 1, 466],
  ["03000000b40400001124000001040000", 143, 1, 467],
  ["03000000b40400001224000003030000", 143, 1, 468],
  ["03000000790000004618000000010000", 146, 1, 469],
  ["03000000373500002210000025050000", 153, 1, 445],
  ["03000000373500002210000030020000", 153, 1, 446],
  ["03000000373500004110000000010000", 621, 1, 446],
  ["0300000037350000411000001b010000", 621, 1, 446],
  ["03000000ac0500001a06000002020000", 154, 1, 470],
  ["03000000373500000411000023000000", 622, 1, 446],
  ["03000000ad1b000001f9000000000000", 623, 1, 471],
  ["0500000047532047616d657061640000", 624, 1, 95],
  ["03000000c01100000140000000010000", 161, 1, 64],
  ["030000006f0e00000102000000000000", 625, 1, 471],
  ["03000000ff1100003133000007010000", 626, 1, 472],
  ["03000000d11800000094000000010000", 173, 1, 473],
  ["030000007d0400000540000001010000", 178, 1, 148],
  ["03000000280400000140000000020000", 179, 1, 148],
  ["030000008f0e00000300000007010000", 180, 1, 474],
  ["03000000790000001c18000000010000", 627, 1, 475],
  ["03000000790000002201000009010000", 627, 1, 95],
  ["030000000d0f00002d00000000100000", 193, 1, 156],
  ["030000000d0f00005f00000000000000", 194, 1, 49],
  ["030000000d0f00005f00000000010000", 194, 1, 156],
  ["030000000d0f00005e00000000000000", 195, 1, 81],
  ["030000000d0f00005e00000000010000", 195, 1, 157],
  ["030000000d0f00008400000000010000", 198, 1, 113],
  ["030000000d0f00008500000000010000", 198, 1, 49],
  ["03000000341a00000302000014010000", 628, 1, 166],
  ["030000000d0f00008800000000010000", 200, 1, 167],
  ["030000000d0f00008700000000010000", 201, 1, 476],
  ["030000000d0f00004d00000000000000", 629, 1, 49],
  ["030000000d0f00003801000008010000", 215, 1, 165],
  ["030000000d0f00009200000000010000", 216, 1, 166],
  ["030000000d0f0000aa00000072050000", 630, 1, 138],
  ["030000000d0f00000002000017010000", 631, 1, 48],
  ["030000000d0f00000002000015010000", 632, 1, 48],
  ["030000000d0f00006e00000000010000", 236, 1, 49],
  ["030000000d0f00006600000000010000", 237, 1, 64],
  ["030000000d0f00006600000000000000", 633, 1, 477],
  ["030000000d0f0000ee00000000010000", 240, 1, 88],
  ["030000000d0f0000c100000072050000", 241, 1, 48],
  ["030000000d0f0000f600000000010000", 634, 1, 95],
  ["03000000242e0000ff0b000000010000", 247, 1, 177],
  ["03000000790000004e95000000010000", 247, 1, 478],
  ["03000000830500006020000000000000", 635, 1, 479],
  ["03000000ef0500000300000000020000", 262, 1, 110],
  ["03000000fd0500000230000001100000", 262, 1, 107],
  ["03000000fd0500000030000010010000", 263, 1, 189],
  ["03000000242f00002d00000007010000", 274, 1, 138],
  ["030000006d04000019c2000000000000", 636, 1, 45],
  ["030000006d04000019c2000000020000", 637, 1, 480],
  ["030000006d04000016c2000000020000", 283, 1, 45],
  ["030000006d04000016c2000000030000", 283, 1, 45],
  ["030000006d04000016c2000014040000", 283, 1, 45],
  ["030000006d04000016c2000000000000", 284, 1, 45],
  ["030000006d04000018c2000000000000", 285, 1, 45],
  ["030000006d04000019c2000005030000", 286, 1, 45],
  ["030000006d0400001fc2000000000000", 286, 1, 471],
  ["030000006d0400001ac2000004000000", 287, 1, 148],
  ["030000006d04000018c2000000010000", 638, 1, 480],
  ["030000004e3700001101000000020000", 293, 1, 208],
  ["03000000380700005032000000010000", 639, 1, 49],
  ["03000000380700008433000000010000", 640, 1, 49],
  ["03000000380700005082000000010000", 641, 1, 64],
  ["03000000380700008483000000010000", 642, 1, 64],
  ["0300000049190000020400001b010000", 643, 1, 481],
  ["03000000790000000600000007010000", 644, 1, 46],
  ["030000008f0e00001330000011010000", 645, 1, 482],
  ["03000000790000004318000000010000", 319, 1, 483],
  ["03000000790000004418000000010000", 320, 1, 484],
  ["03000000242f00007300000000020000", 321, 1, 485],
  ["0300000079000000d218000026010000", 321, 1, 138],
  ["03000000d620000010a7000003010000", 321, 1, 49],
  ["030000008f0e00001030000011010000", 323, 1, 486],
  ["0300000025090000e803000000000000", 324, 1, 487],
  ["03000000790000000318000000010000", 325, 1, 488],
  ["03000000790000000018000000000000", 326, 1, 489],
  ["03000000790000000018000000010000", 326, 1, 489],
  ["030000005e0400002800000002010000", 328, 1, 232],
  ["030000005e0400000300000006010000", 329, 1, 490],
  ["030000005e0400000700000006010000", 329, 1, 491],
  ["030000005e0400002700000001010000", 331, 1, 235],
  ["030000004523000015e0000072050000", 336, 1, 238],
  ["03000000d62000007162000001000000", 646, 1, 492],
  ["03000000c62400002a89000000010000", 647, 1, 493],
  ["03000000c62400002b89000000010000", 647, 1, 446],
  ["03000000853200008906000000010000", 648, 1, 446],
  ["03000000632500007505000000020000", 649, 1, 494],
  ["03000000921200004b46000003020000", 356, 1, 247],
  ["030000001008000001e5000006010000", 359, 1, 250],
  ["03000000ec110000e1a7000001010000", 362, 1, 95],
  ["030000007e0500006920000001010000", 363, 1, 253],
  ["030000007e0500000620000001000000", 364, 1, 254],
  ["030000007e0500000720000001000000", 365, 1, 255],
  ["030000007e0500000920000000000000", 366, 1, 79],
  ["030000007e0500000920000001000000", 366, 1, 79],
  ["030000007e0500000920000010020000", 366, 1, 495],
  ["050000007e05000009200000ff070000", 366, 1, 495],
  ["030000007e0500007320000001010000", 367, 1, 256],
  ["030000007e0500001920000001000000", 368, 1, 496],
  ["030000007e0500001720000001000000", 369, 1, 258],
  ["03000000550900001472000025050000", 370, 1, 497],
  ["030000004b120000014d000000010000", 373, 1, 262],
  ["0300000009120000072f000000010000", 383, 1, 498],
  ["030000006f0e00000901000002010000", 389, 1, 53],
  ["030000008f0e00000300000000000000", 650, 1, 202],
  ["03000000100800000300000006010000", 651, 1, 499],
  ["03000000d620000011a7000000020000", 652, 1, 500],
  ["03000000d620000011a7000010050000", 397, 1, 49],
  ["03000000d62000006dca000000010000", 400, 1, 49],
  ["03000000c62400003a54000000000000", 653, 1, 471],
  ["030000004c0500006802000000000000", 410, 1, 281],
  ["030000004c0500006802000000010000", 410, 1, 281],
  ["030000004c0500006802000072050000", 410, 1, 281],
  ["030000004c050000a00b000000010000", 411, 1, 64],
  ["030000004c050000c405000000000000", 411, 1, 64],
  ["030000004c050000c405000000010000", 411, 1, 64],
  ["030000004c050000c405000021020000", 411, 1, 64],
  ["030000004c050000cc09000000010000", 411, 1, 64],
  ["0300004b4c0500005f0e000000010000", 412, 1, 284],
  ["030000004c050000e60c000000010000", 413, 1, 284],
  ["030000004c050000f20d000000010000", 413, 1, 284],
  ["050000004c050000e60c000000010000", 413, 1, 64],
  ["050000004c050000f20d000000010000", 413, 1, 64],
  ["030000005e040000e002000001000000", 654, 1, 50],
  ["03000000222c00000225000000010000", 655, 1, 49],
  ["03000000222c00000020000000010000", 420, 1, 113],
  ["030000009b2800005600000020020000", 439, 1, 308],
  ["030000009b2800008000000022020000", 441, 1, 310],
  ["030000008916000000fd000000000000", 656, 1, 471],
  ["03000000321500000204000000010000", 446, 1, 49],
  ["03000000321500000104000000010000", 447, 1, 64],
  ["03000000321500000010000000010000", 448, 1, 113],
  ["03000000321500000507000001010000", 449, 1, 493],
  ["03000000321500000011000000010000", 452, 1, 64],
  ["03000000321500000009000000020000", 453, 1, 473],
  ["030000003215000000090000163a0000", 453, 1, 473],
  ["0300000032150000030a000000000000", 657, 1, 471],
  ["03000000632500008005000000010000", 658, 1, 138],
  ["03000000632500002305000000010000", 659, 1, 46],
  ["03000000921200004547000000020000", 454, 1, 501],
  ["03000000790000001100000000000000", 455, 1, 317],
  ["03000000790000001100000005010000", 455, 1, 502],
  ["03000000830500006020000000010000", 455, 1, 318],
  ["0300000003040000c197000000000000", 457, 1, 503],
  ["03000000790000001100000006010000", 460, 1, 504],
  ["03000000341200000400000000000000", 461, 1, 325],
  ["030000006b140000010d000000010000", 465, 1, 113],
  ["030000006b140000130d000000010000", 467, 1, 113],
  ["030000004c0500006802000002100000", 660, 1, 505],
  ["030000006f0e00008701000005010000", 470, 1, 45],
  ["03000000c6240000fefa000000000000", 471, 1, 471],
  ["03000000a30600001af5000000010000", 661, 1, 506],
  ["03000000e804000000a000001b010000", 495, 1, 507],
  ["03000000730700000401000000010000", 501, 1, 249],
  ["03000000a30c00002500000006020000", 508, 1, 353],
  ["03000000811700007e05000000000000", 662, 1, 508],
  ["03000000b40400000a01000000000000", 662, 1, 509],
  ["030000003512000021ab000000000000", 663, 1, 32],
  ["03000000632500007505000000010000", 514, 1, 510],
  ["0300000000f00000f100000000000000", 664, 1, 511],
  ["030000004c050000a00b000000000000", 665, 1, 292],
  ["030000004c050000cc09000000000000", 666, 1, 292],
  ["03000000666600006706000088020000", 520, 1, 512],
  ["030000004c050000da0c000000010000", 521, 1, 366],
  ["030000004c0500003713000000010000", 524, 1, 369],
  ["030000005e0400008e02000001000000", 530, 1, 513],
  ["03000000110100002014000000000000", 667, 1, 514],
  ["03000000110100002014000001000000", 667, 1, 514],
  ["03000000381000002014000001000000", 667, 1, 514],
  ["03000000381000004114000000010000", 534, 1, 515],
  ["05000000484944204465766963650000", 668, 1, 516],
  ["050000004e696d6275732b0000000000", 668, 1, 516],
  ["03000000381000003014000000000000", 535, 1, 471],
  ["03000000381000003114000000000000", 535, 1, 471],
  ["03000000110100001714000000000000", 536, 1, 517],
  ["03000000110100001714000020010000", 536, 1, 517],
  ["03000000457500002211000000010000", 669, 1, 49],
  ["03000000e40a00000307000001000000", 543, 1, 380],
  ["03000000e40a00000207000001000000", 544, 1, 380],
  ["03000000790000001c18000003100000", 551, 1, 518],
  ["03000000591c00002400000021000000", 552, 1, 385],
  ["03000000591c00002600000021000000", 553, 1, 519],
  ["030000004f04000015b3000000000000", 670, 1, 99],
  ["030000004f0400000ed0000000020000", 556, 1, 113],
  ["030000004f04000000b3000000000000", 557, 1, 520],
  ["03000000571d00002100000021000000", 563, 1, 390],
  ["03000000bd12000015d0000000010000", 671, 1, 324],
  ["03000000571d00002000000021000000", 564, 1, 391],
  ["03000000bd12000015d0000000000000", 672, 1, 324],
  ["030000005f140000c501000000020000", 568, 1, 138],
  ["03000000100800000100000000000000", 673, 1, 521],
  ["03000000632500002605000000010000", 674, 1, 518],
  ["03000000c0160000e105000000040000", 675, 1, 522],
  ["03000000151900005678000010010000", 574, 1, 523],
  ["030000006f0e00000302000025040000", 580, 1, 161],
  ["030000006f0e00000702000003060000", 580, 1, 399],
  ["050000005769696d6f74652028303000", 676, 1, 524],
  ["050000005769696d6f74652028313800", 677, 1, 525],
  ["030000005e0400008e02000000000000", 587, 1, 471],
  ["030000005e0400008e02000010010000", 587, 1, 526],
  ["030000005e0400008e02000014010000", 587, 1, 526],
  ["030000006f0e00000104000000000000", 587, 1, 471],
  ["03000000c6240000045d000000000000", 587, 1, 471],
  ["030000005e0400000a0b000000000000", 590, 1, 471],
  ["030000005e040000050b000003090000", 678, 1, 527],
  ["030000005e040000130b000011050000", 592, 1, 446],
  ["030000005e040000200b000011050000", 592, 1, 446],
  ["030000005e040000200b000013050000", 592, 1, 446],
  ["030000005e040000200b000015050000", 592, 1, 446],
  ["030000005e040000d102000000000000", 592, 1, 471],
  ["030000005e040000dd02000000000000", 592, 1, 471],
  ["030000005e040000e002000000000000", 592, 1, 374],
  ["030000005e040000e002000003090000", 592, 1, 374],
  ["030000005e040000e302000000000000", 592, 1, 471],
  ["030000005e040000ea02000000000000", 592, 1, 471],
  ["030000005e040000fd02000003090000", 592, 1, 528],
  ["030000005e040000220b000013050000", 679, 1, 529],
  ["030000005e040000130b000001050000", 593, 1, 446],
  ["030000005e040000130b000005050000", 593, 1, 446],
  ["030000005e040000130b000007050000", 593, 1, 446],
  ["030000005e040000130b000009050000", 593, 1, 451],
  ["030000005e040000130b000013050000", 593, 1, 446],
  ["030000005e040000130b000015050000", 593, 1, 446],
  ["030000005e040000130b000017050000", 593, 1, 446],
  ["030000005e040000130b000022050000", 593, 1, 446],
  ["030000005e040000130b000023050000", 593, 1, 446],
  ["030000005e040000220b000017050000", 593, 1, 446],
  ["030000005e040000220b000021050000", 593, 1, 446],
  ["03000000172700004431000029010000", 680, 1, 530],
  ["03000000120c0000100e000000010000", 681, 1, 113],
  ["03000000120c0000101e000000010000", 681, 1, 113],
  ["03000000c82d00001930000011010000", 3, 2, 420],
  ["05000000c82d00001930000001000000", 3, 2, 420],
  ["03000000c82d00000031000011010000", 4, 2, 421],
  ["03000000c82d00000631000000010000", 5, 2, 328],
  ["03000000c82d00000951000000010000", 6, 2, 422],
  ["03000000021000000090000011010000", 10, 2, 30],
  ["03000000c82d00000090000011010000", 10, 2, 423],
  ["05000000c82d00001038000000010000", 10, 2, 30],
  ["05000000c82d00006a28000000010000", 11, 2, 11],
  ["03000000c82d00001251000011010000", 12, 2, 425],
  ["05000000c82d00001251000000010000", 12, 2, 425],
  ["03000000c82d00001151000011010000", 13, 2, 531],
  ["05000000c82d00001151000000010000", 13, 2, 531],
  ["03000000a30c00002400000011010000", 14, 2, 532],
  ["03000000c82d00000151000000010000", 14, 2, 427],
  ["03000000c82d00000650000011010000", 14, 2, 533],
  ["05000000c82d00005106000000010000", 14, 2, 534],
  ["03000000c82d00000a20000000020000", 682, 2, 535],
  ["03000000c82d00002090000011010000", 15, 2, 536],
  ["05000000c82d00002090000000010000", 15, 2, 536],
  ["03000000c82d00000451000000010000", 16, 2, 422],
  ["03000000c82d00001590000011010000", 18, 2, 30],
  ["05000000c82d00006528000000010000", 18, 2, 30],
  ["03000000c82d00006928000011010000", 19, 2, 433],
  ["05000000c82d00006928000000010000", 19, 2, 433],
  ["05000000c82d00002590000001000000", 20, 2, 537],
  ["03000000008000000210000011010000", 21, 2, 148],
  ["03000000c82d00000310000011010000", 21, 2, 538],
  ["05000000c82d00008010000000010000", 21, 2, 538],
  ["03000000022000000090000011010000", 22, 2, 30],
  ["03000000c82d00000190000011010000", 22, 2, 423],
  ["05000000203800000900000000010000", 22, 2, 30],
  ["05000000c82d00002038000000010000", 22, 2, 432],
  ["03000000c82d00000751000000010000", 23, 2, 539],
  ["05000000c82d00000851000000010000", 23, 2, 539],
  ["03000000c82d00000660000011010000", 24, 2, 425],
  ["03000000c82d00001030000011010000", 24, 2, 425],
  ["05000000c82d00000660000000010000", 24, 2, 425],
  ["03000000c82d00000020000000000000", 683, 2, 328],
  ["06000000c82d00000020000006010000", 683, 2, 328],
  ["03000000c82d00000960000011010000", 25, 2, 440],
  ["05000000c82d00000960000000010000", 25, 2, 440],
  ["03000000c82d00000131000011010000", 26, 2, 31],
  ["03000000c82d00000231000011010000", 26, 2, 31],
  ["03000000c82d00000331000011010000", 26, 2, 31],
  ["03000000c82d00000431000011010000", 26, 2, 31],
  ["03000000c82d00002867000000010000", 27, 2, 441],
  ["03000000c82d00000060000011010000", 29, 2, 531],
  ["05000000c82d00000060000000010000", 29, 2, 30],
  ["05000000c82d00000061000000010000", 29, 2, 432],
  ["030000003512000012ab000010010000", 30, 2, 23],
  ["030000003512000021ab000010010000", 30, 2, 540],
  ["03000000c82d000021ab000010010000", 30, 2, 32],
  ["05000000102800000900000000010000", 30, 2, 32],
  ["05000000c82d00003028000000010000", 30, 2, 32],
  ["05000000c82d00000351000000010000", 31, 2, 43],
  ["03000000c82d00000160000000000000", 32, 2, 25],
  ["03000000c82d00000160000011010000", 32, 2, 30],
  ["03000000c82d00000161000000000000", 32, 2, 25],
  ["03000000c82d00001290000011010000", 32, 2, 25],
  ["05000000c82d00000161000000010000", 32, 2, 31],
  ["05000000c82d00006228000000010000", 32, 2, 30],
  ["03000000c82d00000260000011010000", 33, 2, 531],
  ["05000000c82d00000261000000010000", 33, 2, 531],
  ["05000000202800000900000000010000", 610, 2, 541],
  ["03000000c82d00000631000010010000", 34, 2, 328],
  ["03000000c82d00000631000014010000", 34, 2, 328],
  ["03000000c82d00000760000011010000", 34, 2, 424],
  ["03000000c82d00001130000011010000", 34, 2, 442],
  ["03000000c82d00001230000011010000", 34, 2, 443],
  ["03000000c82d00001330000011010000", 34, 2, 38],
  ["05000000c82d00001230000000010000", 34, 2, 446],
  ["03000000c82d00000b31000014010000", 35, 2, 328],
  ["03000000c82d00001260000011010000", 35, 2, 542],
  ["05000000c82d00001260000001000000", 35, 2, 542],
  ["03000000c82d00000a31000014010000", 36, 2, 328],
  ["03000000c82d00001d30000011010000", 36, 2, 444],
  ["05000000c82d00001b30000001000000", 36, 2, 444],
  ["05000000c82d00001b90000001000000", 684, 2, 443],
  ["03000000c82d00001530000011010000", 37, 2, 446],
  ["03000000c82d00001630000011010000", 37, 2, 446],
  ["03000000c82d00001730000011010000", 37, 2, 446],
  ["03000000c82d00002520000014010000", 685, 2, 328],
  ["06000000c82d00000320000007010000", 685, 2, 328],
  ["03000000c82d00001920000014010000", 686, 2, 328],
  ["03000000c82d00000121000011010000", 38, 2, 446],
  ["05000000c82d00000121000000010000", 38, 2, 446],
  ["05000000a00500003232000001000000", 39, 2, 437],
  ["05000000a00500003232000008010000", 39, 2, 437],
  ["03000000c82d00001890000011010000", 40, 2, 32],
  ["05000000c82d00003032000000010000", 40, 2, 43],
  ["03000000c01100000355000011010000", 687, 2, 49],
  ["030000006f0e00008801000011010000", 45, 2, 48],
  ["030000006f0e00003901000000430000", 688, 2, 328],
  ["030000006f0e00003901000013020000", 689, 2, 328],
  ["030000006f0e00001302000000010000", 690, 2, 328],
  ["030000006f0e00003901000020060000", 691, 2, 328],
  ["03000000100000008200000011010000", 48, 2, 543],
  ["030000007c1800000006000010010000", 692, 2, 54],
  ["05000000491900000204000021000000", 693, 2, 544],
  ["03000000491900001904000011010000", 50, 2, 55],
  ["05000000710100001904000000010000", 50, 2, 545],
  ["0300000008100000e501000001010000", 611, 2, 57],
  ["03000000020500000913000010010000", 52, 2, 446],
  ["03000000373500000710000010010000", 52, 2, 446],
  ["05000000373500004610000001000000", 52, 2, 451],
  ["03000000190e00000110000010010000", 53, 2, 60],
  ["03000000a30c00002700000011010000", 58, 2, 546],
  ["03000000a30c00002800000011010000", 58, 2, 547],
  ["05000000050b00000045000031000000", 612, 2, 548],
  ["05000000050b00000045000040000000", 612, 2, 548],
  ["03000000050b00000579000011010000", 59, 2, 549],
  ["05000000050b00000679000000010000", 59, 2, 550],
  ["030000006a0e00001140000010010000", 60, 2, 67],
  ["03000000503200000110000000000000", 61, 2, 551],
  ["03000000503200000110000011010000", 61, 2, 551],
  ["05000000503200000110000000000000", 61, 2, 551],
  ["05000000503200000110000044010000", 61, 2, 551],
  ["05000000503200000110000046010000", 61, 2, 551],
  ["03000000503200000210000000000000", 62, 2, 552],
  ["03000000503200000210000011010000", 62, 2, 553],
  ["05000000503200000210000000000000", 62, 2, 553],
  ["05000000503200000210000045010000", 62, 2, 553],
  ["05000000503200000210000046010000", 62, 2, 553],
  ["05000000503200000210000047010000", 62, 2, 554],
  ["03000000e30500003207000000010000", 694, 2, 108],
  ["030000008a3500000201000011010000", 64, 2, 446],
  ["030000008a3500000202000011010000", 64, 2, 446],
  ["030000008a3500000302000011010000", 64, 2, 446],
  ["030000008a3500000402000011010000", 64, 2, 446],
  ["03000000c62400001b89000011010000", 695, 2, 446],
  ["03000000d62000002a79000011010000", 70, 2, 64],
  ["03000000c21100000791000011010000", 696, 2, 46],
  ["03000000c31100000791000011010000", 696, 2, 446],
  ["030000005e0400008e02000003030000", 697, 2, 328],
  ["03000000bc2000004d50000011010000", 698, 2, 447],
  ["030000000d0500000308000010010000", 73, 2, 75],
  ["05000000bc2000000055000001000000", 699, 2, 447],
  ["03000000bc2000006412000011010000", 76, 2, 555],
  ["030000006b1400000209000011010000", 78, 2, 45],
  ["030000006b1400000055000011010000", 700, 2, 79],
  ["03000000120c0000300e000011010000", 701, 2, 49],
  ["03000000120c0000310e000011010000", 702, 2, 64],
  ["03000000120c0000200e000011010000", 80, 2, 64],
  ["03000000120c0000210e000011010000", 80, 2, 81],
  ["03000000120c0000f70e000011010000", 703, 2, 167],
  ["03000000d81d00000b00000010010000", 704, 2, 556],
  ["03000000e82000006058000001010000", 87, 2, 46],
  ["03000000af1e00002400000010010000", 705, 2, 557],
  ["030000000b0400003365000000010000", 89, 2, 89],
  ["03000000632500007a05000001020000", 706, 2, 138],
  ["03000000260900008888000000010000", 92, 2, 462],
  ["03000000a306000022f6000011010000", 707, 2, 463],
  ["03000000791d00000103000010010000", 619, 2, 96],
  ["030000006f0e00003001000001010000", 105, 2, 49],
  ["03000000c11100000191000011010000", 708, 2, 46],
  ["03000000242f00009100000000010000", 709, 2, 328],
  ["030000006e0500000320000010010000", 116, 2, 109],
  ["030000006e0500000720000010010000", 121, 2, 111],
  ["030000007d0400000640000010010000", 122, 2, 112],
  ["03000000430b00000300000000010000", 124, 2, 558],
  ["030000006f0e00008401000011010000", 130, 2, 48],
  ["030000006f0e00008101000011010000", 131, 2, 48],
  ["030000006f0e00008001000011010000", 132, 2, 48],
  ["03000000852100000201000010010000", 135, 2, 45],
  ["05000000b40400001224000001010000", 710, 2, 559],
  ["03000000d73700001424000004010000", 711, 2, 560],
  ["03000000b40400001124000011010000", 143, 2, 467],
  ["03000000b40400001224000011010000", 143, 2, 468],
  ["05000000151900004000000001000000", 143, 2, 561],
  ["03000000defa000001c0000000000000", 712, 2, 562],
  ["030000007e0500003703000000000000", 146, 2, 563],
  ["19000000030000000300000002030000", 713, 2, 564],
  ["03000000373500000b10000019010000", 714, 2, 328],
  ["03000000ac0500005b05000010010000", 150, 2, 138],
  ["03000000bc2000000055000011010000", 150, 2, 518],
  ["03000000558500001b06000010010000", 715, 2, 367],
  ["05000000ac0500002d0200001b010000", 716, 2, 565],
  ["03000000ac0500007a05000011010000", 717, 2, 566],
  ["03000000373500005810000001020000", 718, 2, 451],
  ["03000000373500009710000001020000", 719, 2, 451],
  ["03000000ac0500001a06000011010000", 154, 2, 470],
  ["03000000373500000410000044010000", 155, 2, 328],
  ["03000000bc2000005656000011010000", 720, 2, 49],
  ["03000000373500009410000010010000", 156, 2, 446],
  ["0500000047532047616d657061640000", 624, 2, 95],
  ["030000006f0e00000104000000010000", 721, 2, 328],
  ["030000008f0e00000800000010010000", 722, 2, 46],
  ["03000000451300000010000010010000", 167, 2, 95],
  ["03000000f025000021c1000010010000", 171, 2, 46],
  ["03000000f0250000c283000010010000", 723, 2, 49],
  ["190000004b4800000010000000010000", 724, 2, 567],
  ["190000004b4800000010000001010000", 724, 2, 568],
  ["190000004b4800000011000000010000", 725, 2, 569],
  ["03000000f0250000c183000010010000", 726, 2, 49],
  ["03000000d11800000094000011010000", 173, 2, 473],
  ["05000000d11800000094000000010000", 173, 2, 473],
  ["0300000079000000d418000000010000", 727, 2, 328],
  ["030000005e0400008e02000001010000", 728, 2, 328],
  ["030000007d0400000540000000010000", 178, 2, 148],
  ["03000000280400000140000000010000", 179, 2, 148],
  ["030000007d0400000740000000010000", 729, 2, 570],
  ["030000008f0e00000610000000010000", 180, 2, 100],
  ["030000008f0e00001200000010010000", 180, 2, 44],
  ["0500000047532067616d657061640000", 730, 2, 571],
  ["03000000f0250000c383000010010000", 731, 2, 46],
  ["030000008a2e0000dd10000011010000", 183, 2, 151],
  ["030000008a2e0000df10000011010000", 184, 2, 152],
  ["06000000adde0000efbe000002010000", 732, 2, 328],
  ["03000000d81400000862000011010000", 733, 2, 572],
  ["03000000c9110000f055000011010000", 734, 2, 95],
  ["030000000d0f00006d00000020010000", 735, 2, 573],
  ["030000000d0f00008400000011010000", 736, 2, 113],
  ["030000000d0f00005f00000011010000", 194, 2, 156],
  ["030000000d0f00005e00000011010000", 195, 2, 157],
  ["030000000d0f00005001000009040000", 737, 2, 328],
  ["030000000d0f00008500000010010000", 198, 2, 49],
  ["030000000d0f00008600000002010000", 199, 2, 574],
  ["030000000d0f00003701000013010000", 628, 2, 575],
  ["030000000d0f00008800000011010000", 200, 2, 167],
  ["030000000d0f00008700000011010000", 201, 2, 576],
  ["030000000d0f00001000000011010000", 738, 2, 53],
  ["03000000ad1b000003f5000033050000", 739, 2, 577],
  ["030000000d0f00004d00000011010000", 629, 2, 49],
  ["030000000d0f0000fb00000011010000", 740, 2, 138],
  ["03000000ad1b000001f5000033050000", 741, 2, 328],
  ["030000000d0f00003801000011010000", 215, 2, 165],
  ["030000000d0f00009200000011010000", 216, 2, 166],
  ["030000000d0f00001100000011010000", 218, 2, 49],
  ["030000000d0f00002200000011010000", 218, 2, 53],
  ["030000000d0f00006a00000011010000", 221, 2, 113],
  ["030000000d0f00006b00000011010000", 221, 2, 49],
  ["030000000d0f00001600000000010000", 742, 2, 578],
  ["030000000d0f0000aa00000011010000", 630, 2, 138],
  ["030000000d0f00008501000017010000", 631, 2, 328],
  ["030000000d0f00008501000015010000", 632, 2, 328],
  ["030000000d0f00006e00000011010000", 236, 2, 49],
  ["030000000d0f00006600000011010000", 237, 2, 64],
  ["030000000d0f0000ee00000011010000", 240, 2, 579],
  ["030000000d0f0000c100000011010000", 241, 2, 48],
  ["030000000d0f00006700000001010000", 243, 2, 328],
  ["030000000d0f0000ab01000011010000", 244, 2, 580],
  ["050000000d0f00009601000091000000", 244, 2, 580],
  ["050000000d0f0000f600000001000000", 634, 2, 79],
  ["03000000341a000005f7000010010000", 743, 2, 484],
  ["05000000242e00000b20000001000000", 246, 2, 176],
  ["03000000242e00002811000000010000", 744, 2, 328],
  ["03000000242e0000ff0b000011010000", 247, 2, 177],
  ["03000000790000004e95000010010000", 247, 2, 581],
  ["03000000242e00006a38000010010000", 251, 2, 181],
  ["03000000242e00008816000001010000", 745, 2, 328],
  ["03000000f00300008d03000011010000", 252, 2, 446],
  ["05000000f00300008d04000000010000", 252, 2, 446],
  ["03000000830500006020000010010000", 635, 2, 479],
  ["03000000d80400004aea000011010000", 746, 2, 582],
  ["03000000d80400004bea000011010000", 746, 2, 582],
  ["030000008a2e0000d910000011010000", 747, 2, 582],
  ["030000008a2e0000e910000011010000", 747, 2, 583],
  ["030000008f0e00001330000001010000", 748, 2, 584],
  ["050000006964726f69643a636f6e0000", 749, 2, 45],
  ["03000000b50700001503000010010000", 750, 2, 337],
  ["03000000d80400008200000003000000", 751, 2, 585],
  ["03000000120c00000500000010010000", 262, 2, 110],
  ["03000000ef0500000300000000010000", 262, 2, 110],
  ["03000000fd0500000230000000010000", 262, 2, 107],
  ["03000000fd0500000030000000010000", 752, 2, 189],
  ["03000000fd0500002a26000000010000", 753, 2, 586],
  ["0500000049190000020400001b010000", 754, 2, 587],
  ["03000000632500007505000011010000", 755, 2, 138],
  ["0500000049190000030400001b010000", 756, 2, 367],
  ["05000000491900000204000000000000", 757, 2, 518],
  ["03000000300f00001101000010010000", 758, 2, 337],
  ["03000000300f00001001000010010000", 759, 2, 337],
  ["03000000300f00000b01000010010000", 760, 2, 145],
  ["03000000ba2200002010000001010000", 761, 2, 588],
  ["03000000bd12000003c0000010010000", 271, 2, 45],
  ["03000000242f00002d00000011010000", 274, 2, 138],
  ["03000000242f00008a00000011010000", 274, 2, 485],
  ["03000000314100001935000000010000", 762, 2, 589],
  ["030000006f0e0000da02000008640000", 763, 2, 328],
  ["030000006f0e00000103000000020000", 764, 2, 328],
  ["030000006f0e000001f5000010010000", 765, 2, 328],
  ["030000006d040000d1ca000000000000", 766, 2, 45],
  ["030000006d040000d1ca000011010000", 766, 2, 45],
  ["030000006d04000016c2000010010000", 283, 2, 45],
  ["030000006d04000016c2000011010000", 283, 2, 45],
  ["030000006d0400001dc2000014400000", 284, 2, 328],
  ["030000006d0400001ec2000019200000", 285, 2, 328],
  ["030000006d0400001ec2000020200000", 285, 2, 328],
  ["030000006d04000019c2000011010000", 286, 2, 45],
  ["030000006d0400001fc2000005030000", 286, 2, 328],
  ["030000006d0400001ac2000010010000", 287, 2, 148],
  ["030000006d04000018c2000010010000", 638, 2, 45],
  ["030000006d04000019c2000010010000", 638, 2, 45],
  ["030000006d0400000ac2000010010000", 291, 2, 207],
  ["030000006d04000011c2000010010000", 291, 2, 590],
  ["050000004e3700001101000000020000", 293, 2, 208],
  ["03000000380700008031000011010000", 295, 2, 49],
  ["03000000380700008081000011010000", 767, 2, 49],
  ["05000000380700006652000025010000", 298, 2, 49],
  ["03000000380700008532000010010000", 768, 2, 591],
  ["03000000380700005032000011010000", 299, 2, 49],
  ["03000000380700005082000011010000", 300, 2, 64],
  ["03000000ad1b00002ef0000090040000", 769, 2, 592],
  ["03000000380700001888000010010000", 770, 2, 156],
  ["03000000380700003888000010010000", 770, 2, 156],
  ["03000000380700008034000011010000", 771, 2, 156],
  ["03000000380700008084000011010000", 772, 2, 157],
  ["03000000380700008433000011010000", 311, 2, 49],
  ["03000000380700008483000011010000", 312, 2, 64],
  ["03000000380700001647000010040000", 773, 2, 328],
  ["03000000380700003847000090040000", 773, 2, 593],
  ["03000000ad1b000016f0000090040000", 773, 2, 328],
  ["03000000120c00000500000000010000", 774, 2, 594],
  ["030000008f0e00001330000010010000", 645, 2, 225],
  ["03000000790000003018000011010000", 317, 2, 595],
  ["03000000790000004318000010010000", 319, 2, 132],
  ["03000000790000004418000010010000", 320, 2, 136],
  ["03000000242f00007300000011010000", 321, 2, 485],
  ["0300000079000000d218000011010000", 321, 2, 49],
  ["03000000d620000010a7000011010000", 321, 2, 45],
  ["03000000242f0000f700000001010000", 775, 2, 328],
  ["030000008f0e00001030000010010000", 323, 2, 226],
  ["0300000025090000e803000001010000", 324, 2, 227],
  ["03000000790000000318000011010000", 325, 2, 228],
  ["03000000790000000018000011010000", 326, 2, 45],
  ["03000000b50700001203000010010000", 776, 2, 337],
  ["03000000b50700004f00000000010000", 776, 2, 596],
  ["03000000780000000600000010010000", 777, 2, 597],
  ["030000005e0400002800000000010000", 328, 2, 232],
  ["030000005e0400000300000000010000", 329, 2, 490],
  ["030000005e0400000700000000010000", 329, 2, 491],
  ["030000005e0400000e00000000010000", 330, 2, 598],
  ["030000005e0400002700000000010000", 331, 2, 235],
  ["030000005e0400008e02000001000000", 778, 2, 174],
  ["030000005e0400008e02000004010000", 778, 2, 328],
  ["030000005e0400008e02000056210000", 778, 2, 328],
  ["030000005e0400008e02000062230000", 778, 2, 328],
  ["030000005e0400008502000000010000", 779, 2, 599],
  ["030000005e0400008902000021010000", 779, 2, 599],
  ["030000005e040000d102000001010000", 780, 2, 328],
  ["030000005e040000d102000003020000", 780, 2, 328],
  ["030000005e040000dd02000003020000", 780, 2, 328],
  ["030000005e040000ea02000008040000", 780, 2, 328],
  ["030000005e040000ea0200000f050000", 780, 2, 328],
  ["060000005e040000120b000009050000", 780, 2, 600],
  ["060000005e040000120b000014050000", 780, 2, 328],
  ["030000005e040000e302000003020000", 781, 2, 328],
  ["030000005e040000000b000007040000", 782, 2, 601],
  ["030000005e040000000b000008040000", 782, 2, 601],
  ["050000005e040000050b000003090000", 782, 2, 602],
  ["050000005e0400008e02000030110000", 782, 2, 603],
  ["030000005e040000120b00000b050000", 783, 2, 328],
  ["030000005e040000120b000016050000", 783, 2, 328],
  ["030000005e040000120b000017050000", 783, 2, 328],
  ["060000005e040000120b000001050000", 783, 2, 328],
  ["03000000030000000300000002000000", 784, 2, 604],
  ["03000000790000001c18000010010000", 336, 2, 367],
  ["050000004d4f435554452d3035335800", 785, 2, 95],
  ["05000000e80400006e0400001b010000", 786, 2, 367],
  ["050000004d4f435554452d3035305800", 787, 2, 518],
  ["05000000d6200000e589000001000000", 338, 2, 492],
  ["05000000d6200000ad0d000001000000", 339, 2, 605],
  ["05000000d62000007162000001000000", 646, 2, 492],
  ["03000000c62400002b89000011010000", 647, 2, 446],
  ["05000000c62400002a89000000010000", 647, 2, 481],
  ["05000000c62400001a89000000010000", 788, 2, 446],
  ["03000000250900006688000000010000", 789, 2, 108],
  ["030000005e0400008e02000010020000", 790, 2, 606],
  ["03000000f70600000100000000010000", 344, 2, 243],
  ["030000006b1400000906000014010000", 791, 2, 328],
  ["0300000085320000030c000011010000", 792, 2, 138],
  ["03000000853200000706000011010000", 792, 2, 46],
  ["03000000853200000706000012010000", 792, 2, 328],
  ["030000006b140000010c000010010000", 347, 2, 79],
  ["05000000853200000503000000010000", 793, 2, 446],
  ["0300000085320000160d000011010000", 349, 2, 64],
  ["0300000085320000170d000011010000", 349, 2, 64],
  ["0300000085320000180d000011010000", 349, 2, 113],
  ["0300000085320000190d000011010000", 349, 2, 64],
  ["030000000d0f00000900000010010000", 794, 2, 49],
  ["030000004f1f00000800000011010000", 795, 2, 595],
  ["0300000092120000474e000000010000", 355, 2, 246],
  ["03000000790000004518000010010000", 358, 2, 132],
  ["030000001008000001e5000010010000", 359, 2, 250],
  ["060000007e0500003713000000000000", 796, 2, 607],
  ["03000000790000004618000010010000", 797, 2, 608],
  ["03000000ec110000e1a7000010010000", 362, 2, 95],
  ["030000007e0500006920000011010000", 363, 2, 253],
  ["060000004e696e74656e646f20537700", 798, 2, 609],
  ["060000007e0500000620000000000000", 798, 2, 609],
  ["060000007e0500000820000000000000", 798, 2, 609],
  ["050000004c69632050726f20436f6e00", 799, 2, 238],
  ["030000007e0500000620000001000000", 364, 2, 254],
  ["050000007e0500000620000001000000", 364, 2, 254],
  ["050000007e0500000620000001800000", 364, 2, 610],
  ["030000007e0500000720000001000000", 365, 2, 255],
  ["050000007e0500000720000001000000", 365, 2, 255],
  ["050000007e0500000720000001800000", 365, 2, 611],
  ["030000007e0500000920000000026803", 366, 2, 612],
  ["030000007e0500000920000011810000", 366, 2, 613],
  ["050000007e0500000920000001000000", 366, 2, 238],
  ["050000007e0500000920000001800000", 366, 2, 613],
  ["05000000010000000100000003000000", 800, 2, 574],
  ["050000007e0500003003000001000000", 801, 2, 614],
  ["050000005a1d00000218000003000000", 802, 2, 446],
  ["030000007e0500007320000011010000", 367, 2, 256],
  ["030000007e0500001920000011810000", 368, 2, 615],
  ["050000007e0500001920000001000000", 368, 2, 496],
  ["050000007e0500001920000001800000", 368, 2, 615],
  ["030000007e0500001e20000011810000", 803, 2, 616],
  ["030000007e0500001720000011810000", 369, 2, 617],
  ["050000007e0500001720000001000000", 369, 2, 618],
  ["050000007e0500001720000001800000", 369, 2, 617],
  ["03000000550900001072000011010000", 370, 2, 619],
  ["03000000550900001472000011010000", 370, 2, 620],
  ["05000000550900001472000001000000", 370, 2, 620],
  ["030000004b120000014d000000010000", 373, 2, 262],
  ["03000000451300000830000010010000", 804, 2, 88],
  ["19000000010000000200000011000000", 805, 2, 621],
  ["05000000362800000100000002010000", 384, 2, 267],
  ["05000000362800000100000003010000", 384, 2, 267],
  ["05000000362800000100000004010000", 384, 2, 622],
  ["03000000ff1100003133000010010000", 386, 2, 46],
  ["030000006f0e0000b802000001010000", 806, 2, 328],
  ["030000006f0e0000b802000013020000", 806, 2, 328],
  ["030000006f0e00006401000001010000", 807, 2, 328],
  ["030000006f0e0000d702000006640000", 808, 2, 623],
  ["030000006f0e00003101000000010000", 809, 2, 328],
  ["030000006f0e00008501000011010000", 810, 2, 500],
  ["030000006f0e0000c802000012010000", 811, 2, 328],
  ["030000006f0e00002f01000011010000", 812, 2, 49],
  ["030000006f0e00002801000011010000", 813, 2, 45],
  ["030000006f0e00000901000011010000", 389, 2, 53],
  ["030000006f0e0000a702000023020000", 814, 2, 328],
  ["03000000ad1b000004f9000000010000", 815, 2, 592],
  ["030000006f0e0000f102000000000000", 816, 2, 328],
  ["030000006f0e0000a802000023020000", 817, 2, 574],
  ["030000006f0e0000b20200000f010000", 817, 2, 624],
  ["030000006f0e0000d802000006640000", 818, 2, 328],
  ["030000006f0e0000ef02000007640000", 819, 2, 328],
  ["03000000c62400000053000000010000", 820, 2, 328],
  ["03000000c62400003a54000001010000", 821, 2, 328],
  ["03000000d62000000540000001010000", 822, 2, 328],
  ["03000000d620000011a7000011010000", 393, 2, 49],
  ["03000000dd62000015a7000011010000", 394, 2, 48],
  ["03000000d620000012a7000011010000", 395, 2, 48],
  ["03000000d62000000140000001010000", 823, 2, 174],
  ["03000000dd62000016a7000000000000", 396, 2, 48],
  ["03000000c62400001a53000000010000", 824, 2, 328],
  ["03000000d620000013a7000011010000", 397, 2, 48],
  ["03000000d62000006dca000011010000", 400, 2, 49],
  ["03000000d620000014a7000011010000", 402, 2, 48],
  ["03000000c62400001a58000001010000", 653, 2, 328],
  ["03000000d62000000220000001010000", 653, 2, 625],
  ["03000000d62000000228000001010000", 653, 2, 328],
  ["03000000c62400001a54000001010000", 825, 2, 328],
  ["03000000d62000000240000001010000", 826, 2, 174],
  ["03000000d62000000520000050010000", 827, 2, 328],
  ["03000000d62000000b20000001010000", 827, 2, 328],
  ["03000000d62000000f20000001010000", 827, 2, 626],
  ["03000000d62000006520000002010000", 827, 2, 328],
  ["030000006d040000d2ca000011010000", 828, 2, 45],
  ["03000000250900000017000010010000", 829, 2, 627],
  ["03000000ff1100004133000010010000", 409, 2, 202],
  ["03000000120c0000160e000011010000", 410, 2, 88],
  ["03000000341a00003608000011010000", 410, 2, 49],
  ["030000004c0500006802000010010000", 410, 2, 281],
  ["030000004c0500006802000010810000", 410, 2, 628],
  ["030000004c0500006802000011010000", 410, 2, 281],
  ["030000004c0500006802000011810000", 410, 2, 628],
  ["030000005f1400003102000010010000", 410, 2, 46],
  ["030000006f0e00001402000011010000", 410, 2, 49],
  ["030000008f0e00000300000010010000", 410, 2, 46],
  ["050000004c0500006802000000000000", 410, 2, 281],
  ["050000004c0500006802000000010000", 410, 2, 629],
  ["050000004c0500006802000000800000", 410, 2, 628],
  ["050000004c0500006802000000810000", 410, 2, 628],
  ["05000000504c415953544154494f4e00", 410, 2, 281],
  ["060000004c0500006802000000010000", 410, 2, 281],
  ["030000004c050000a00b000011010000", 411, 2, 64],
  ["030000004c050000a00b000011810000", 411, 2, 630],
  ["030000004c050000c405000000810000", 411, 2, 630],
  ["030000004c050000c405000011010000", 411, 2, 64],
  ["030000004c050000c405000011810000", 411, 2, 630],
  ["030000004c050000cc09000000010000", 411, 2, 64],
  ["030000004c050000cc09000011010000", 411, 2, 64],
  ["030000004c050000cc09000011810000", 411, 2, 630],
  ["03000000c01100000140000011010000", 411, 2, 164],
  ["050000004c050000c405000000010000", 411, 2, 64],
  ["050000004c050000c405000000810000", 411, 2, 630],
  ["050000004c050000c405000001800000", 411, 2, 630],
  ["050000004c050000cc09000000010000", 411, 2, 64],
  ["050000004c050000cc09000000810000", 411, 2, 630],
  ["050000004c050000cc09000001800000", 411, 2, 630],
  ["0300004b4c0500005f0e000011010000", 412, 2, 284],
  ["030000004c050000e60c000011010000", 413, 2, 284],
  ["030000004c050000e60c000011810000", 413, 2, 630],
  ["030000004c050000f20d000011010000", 413, 2, 284],
  ["030000004c050000f20d000011810000", 413, 2, 630],
  ["050000004c050000e60c000000010000", 413, 2, 64],
  ["050000004c050000e60c000000810000", 413, 2, 630],
  ["050000004c050000f20d000000010000", 413, 2, 64],
  ["050000004c050000f20d000000810000", 413, 2, 630],
  ["03000000300f00001211000011010000", 421, 2, 631],
  ["03000000222c00000225000011010000", 655, 2, 49],
  ["03000000222c00000025000011010000", 830, 2, 64],
  ["03000000222c00001220000011010000", 831, 2, 477],
  ["03000000222c00001020000011010000", 832, 2, 88],
  ["03000000222c00000020000011010000", 833, 2, 632],
  ["03000000300f00001210000010010000", 422, 2, 633],
  ["03000000222c00000223000011010000", 424, 2, 49],
  ["03000000222c00000023000011010000", 425, 2, 64],
  ["030000009b2800000300000001010000", 834, 2, 634],
  ["030000009b2800004200000001010000", 835, 2, 249],
  ["030000009b2800006500000000000000", 431, 2, 298],
  ["030000009b2800006500000001010000", 431, 2, 298],
  ["03000000401700007f05000001010000", 432, 2, 635],
  ["030000009b2800003200000001010000", 432, 2, 298],
  ["030000009b2800006000000001010000", 432, 2, 298],
  ["030000009b2800003c00000001010000", 434, 2, 301],
  ["030000009b2800006100000001010000", 434, 2, 301],
  ["030000009b2800006300000001010000", 434, 2, 301],
  ["030000009b2800006400000001010000", 434, 2, 301],
  ["030000009b2800008000000020020000", 441, 2, 636],
  ["030000009b2800008000000001010000", 836, 2, 636],
  ["03000000f8270000bf0b000011010000", 445, 2, 446],
  ["030000008916000001fd000024010000", 837, 2, 637],
  ["03000000321500000204000011010000", 446, 2, 49],
  ["03000000321500000104000011010000", 447, 2, 64],
  ["03000000321500000810000011010000", 838, 2, 638],
  ["03000000321500000010000011010000", 448, 2, 113],
  ["03000000321500000507000000010000", 449, 2, 493],
  ["05000000321500000a10000001000000", 839, 2, 579],
  ["03000000321500000011000011010000", 452, 2, 64],
  ["030000008916000000fe000024010000", 840, 2, 328],
  ["03000000c6240000045d000024010000", 840, 2, 328],
  ["03000000c6240000045d000025010000", 840, 2, 328],
  ["03000000321500000009000011010000", 453, 2, 473],
  ["050000003215000000090000163a0000", 453, 2, 473],
  ["0300000032150000030a000001010000", 657, 2, 328],
  ["03000000321500000b10000011010000", 841, 2, 64],
  ["0300000032150000140a000001010000", 842, 2, 328],
  ["0300000032150000290a000001010000", 843, 2, 328],
  ["030000000d0f0000c100000010010000", 844, 2, 639],
  ["03000000790000001100000010010000", 455, 2, 640],
  ["03000000632500007805000011010000", 456, 2, 641],
  ["03000000790000001600000011010000", 456, 2, 642],
  ["0300000003040000c197000011010000", 457, 2, 321],
  ["03000000600e00001011000011010000", 458, 2, 322],
  ["03000000602500007005000011010000", 458, 2, 322],
  ["03000000643900008210000010010000", 845, 2, 643],
  ["190000004b4800000111000000010000", 846, 2, 644],
  ["0300000081170000990a000001010000", 847, 2, 67],
  ["0300000000f000000300000000010000", 848, 2, 645],
  ["00000000526574726f53746f6e653200", 849, 2, 646],
  ["03000000341200000400000000010000", 461, 2, 325],
  ["030000006b140000010d000011010000", 465, 2, 113],
  ["030000006b140000130d000011010000", 467, 2, 113],
  ["030000006f0e00001f01000000010000", 468, 2, 328],
  ["030000006f0e00008701000011010000", 470, 2, 48],
  ["030000006f0e00001e01000011010000", 471, 2, 49],
  ["03000000c6240000fefa000000010000", 850, 2, 328],
  ["030000006f0e00004601000001010000", 851, 2, 647],
  ["030000008305000000a0000010010000", 473, 2, 330],
  ["03000000830500005020000010010000", 852, 2, 285],
  ["030000006f0e00001311000011010000", 481, 2, 334],
  ["03000000a306000023f6000011010000", 853, 2, 336],
  ["03000000a30600001005000000010000", 854, 2, 648],
  ["03000000a30600000701000000010000", 484, 2, 338],
  ["03000000a30600000cff000010010000", 485, 2, 649],
  ["03000000a30600000d5f000010010000", 486, 2, 650],
  ["03000000a30600000c04000011010000", 487, 2, 651],
  ["03000000a306000018f5000010010000", 855, 2, 652],
  ["03000000300f00001201000010010000", 856, 2, 337],
  ["03000000a30600000901000000010000", 490, 2, 653],
  ["03000000a30600000b04000000010000", 857, 2, 654],
  ["03000000a306000020f6000011010000", 858, 2, 336],
  ["05000000e804000000a000001b010000", 495, 2, 655],
  ["03000000d81d00000e00000010010000", 859, 2, 656],
  ["03000000952e00004b43000011010000", 860, 2, 657],
  ["03000000952e00004d43000011010000", 860, 2, 657],
  ["03000000952e00004e43000011010000", 860, 2, 657],
  ["03000000a30c00002500000011010000", 508, 2, 353],
  ["03000000790000001100000011010000", 662, 2, 658],
  ["03000000b40400000a01000000010000", 662, 2, 358],
  ["03000000632500002305000010010000", 514, 2, 46],
  ["03000000632500002605000010010000", 514, 2, 446],
  ["03000000632500002705000010010000", 514, 2, 659],
  ["03000000632500007505000010010000", 514, 2, 138],
  ["03000000bc2000000055000010010000", 514, 2, 367],
  ["05000000632500007606000000000000", 514, 2, 659],
  ["03000000341a00000908000010010000", 861, 2, 95],
  ["03000000250900000500000000010000", 862, 2, 108],
  ["030000004b2900000430000011000000", 863, 2, 328],
  ["03000000790000002601000011010000", 517, 2, 324],
  ["050000004c050000cc09000001000000", 864, 2, 64],
  ["03000000666600006706000000010000", 520, 2, 364],
  ["03000000d9040000160f000000010000", 520, 2, 202],
  ["030000004c050000da0c000011010000", 521, 2, 366],
  ["03000000ff000000cb01000010010000", 523, 2, 368],
  ["030000004c0500003713000011010000", 524, 2, 660],
  ["030000005e0400008e02000073050000", 529, 2, 328],
  ["030000005e0400008e02000020200000", 865, 2, 328],
  ["03000000de280000ff11000001000000", 530, 2, 328],
  ["05000000381000001214000001000000", 533, 2, 661],
  ["05000000381000004114000000010000", 534, 2, 515],
  ["050000004e696d6275732b0000000000", 668, 2, 662],
  ["03000000381000003014000075010000", 535, 2, 328],
  ["03000000381000003114000075010000", 535, 2, 328],
  ["0500000011010000311400001b010000", 535, 2, 663],
  ["05000000110100001914000009010000", 536, 2, 664],
  ["03000000ad1b000038f0000090040000", 866, 2, 665],
  ["030000003b07000004a1000000010000", 867, 2, 666],
  ["030000001f08000001e4000010010000", 538, 2, 324],
  ["03000000666600000488000000010000", 868, 2, 97],
  ["0300000000f00000f100000000010000", 869, 2, 326],
  ["030000008f0e00000d31000010010000", 870, 2, 49],
  ["03000000457500000401000011010000", 871, 2, 667],
  ["03000000457500002211000010010000", 872, 2, 138],
  ["030000008f0e00001431000010010000", 873, 2, 49],
  ["03000000e40a00000307000011010000", 543, 2, 380],
  ["03000000e40a00000207000011010000", 544, 2, 380],
  ["03000000ba2200000701000001010000", 874, 2, 283],
  ["03000000790000001c18000011010000", 551, 2, 475],
  ["03000000591c00002400000010010000", 552, 2, 121],
  ["03000000591c00002600000010010000", 553, 2, 668],
  ["030000004f04000015b3000001010000", 670, 2, 99],
  ["030000004f04000015b3000010010000", 554, 2, 99],
  ["030000004f04000020b3000010010000", 875, 2, 99],
  ["030000004f04000023b3000000010000", 555, 2, 7],
  ["030000004f0400000ed0000011010000", 556, 2, 113],
  ["030000004f04000055b6000000010000", 876, 2, 669],
  ["03000000b50700000399000000010000", 877, 2, 670],
  ["030000004f04000003b3000010010000", 878, 2, 671],
  ["030000004f04000000b3000010010000", 557, 2, 387],
  ["030000004f04000004b3000010010000", 557, 2, 99],
  ["030000004f04000026b3000002040000", 879, 2, 328],
  ["03000000c6240000025b000002020000", 880, 2, 328],
  ["030000004f04000008d0000000010000", 558, 2, 7],
  ["030000004f04000009d0000000010000", 558, 2, 49],
  ["030000004f04000007d0000000010000", 881, 2, 49],
  ["030000004f04000012b3000010010000", 882, 2, 99],
  ["03000000571d00002000000010010000", 564, 2, 362],
  ["03000000bd12000015d0000010010000", 672, 2, 324],
  ["03000000d814000007cd000011010000", 883, 2, 672],
  ["030000005e0400008e02000070050000", 884, 2, 328],
  ["03000000c01100000591000011010000", 884, 2, 46],
  ["03000000680a00000300000003000000", 885, 2, 673],
  ["03000000780300000300000003000000", 885, 2, 673],
  ["03000000e00d00000300000003000000", 885, 2, 673],
  ["03000000f00600000300000003000000", 885, 2, 673],
  ["030000005f140000c501000010010000", 568, 2, 138],
  ["03000000f51000001370000000000000", 886, 2, 328],
  ["03000000f51000001370000000010000", 886, 2, 328],
  ["06000000f51000000870000003010000", 887, 2, 328],
  ["05000000f51000008f01000001000000", 888, 2, 79],
  ["03000000100800000100000010010000", 889, 2, 202],
  ["03000000c0160000e105000010010000", 675, 2, 674],
  ["030000006f0e00001211000010010000", 890, 2, 494],
  ["03000000151900005678000010010000", 574, 2, 518],
  ["03000000100800000300000010010000", 891, 2, 202],
  ["03000000790000000600000007010000", 891, 2, 252],
  ["03000000790000001100000000010000", 891, 2, 675],
  ["03000000de2800000112000001000000", 892, 2, 676],
  ["03000000de2800000112000011010000", 892, 2, 677],
  ["03000000de2800000211000001000000", 892, 2, 676],
  ["03000000de2800000211000011010000", 892, 2, 678],
  ["03000000de2800004211000001000000", 892, 2, 676],
  ["03000000de2800004211000011010000", 892, 2, 679],
  ["03000000de280000fc11000001000000", 892, 2, 647],
  ["05000000de2800000212000001000000", 892, 2, 676],
  ["05000000de2800000511000001000000", 892, 2, 676],
  ["05000000de2800000611000001000000", 892, 2, 676],
  ["03000000de2800000512000010010000", 893, 2, 680],
  ["03000000de2800000512000011010000", 893, 2, 681],
  ["03000000790000001a18000011010000", 579, 2, 49],
  ["03000000790000001b18000011010000", 579, 2, 113],
  ["030000006f0e00000302000011010000", 894, 2, 161],
  ["030000006f0e00000702000011010000", 894, 2, 399],
  ["05000000040700000198000001000000", 895, 2, 446],
  ["05000000ac0500003232000001000000", 896, 2, 682],
  ["05000000434f4d4d414e440000000000", 897, 2, 683],
  ["0000000058626f782033363020576900", 587, 2, 684],
  ["030000005e0400001907000000010000", 587, 2, 637],
  ["030000005e0400008e02000000010000", 587, 2, 328],
  ["030000005e0400008e02000002010000", 587, 2, 328],
  ["030000005e0400008e02000010010000", 587, 2, 328],
  ["030000005e0400008e02000014010000", 587, 2, 328],
  ["030000005e0400008e02000047010000", 587, 2, 328],
  ["030000005e0400008e02000072050000", 587, 2, 328],
  ["030000005e0400009102000007010000", 587, 2, 637],
  ["030000005e040000a102000000010000", 587, 2, 637],
  ["030000005e040000a102000007010000", 587, 2, 328],
  ["030000005e040000a102000030060000", 587, 2, 328],
  ["030000006f0e00001503000000020000", 587, 2, 328],
  ["030000005e040000a102000014010000", 589, 2, 637],
  ["0000000058626f782047616d65706100", 591, 2, 473],
  ["030000005e0400000202000000010000", 591, 2, 599],
  ["030000006f0e00001304000000010000", 591, 2, 328],
  ["03000000ffff0000ffff000000010000", 591, 2, 599],
  ["030000005e0400000a0b000005040000", 592, 2, 685],
  ["030000005e040000d102000002010000", 592, 2, 328],
  ["030000005e040000ea02000000000000", 592, 2, 328],
  ["030000005e040000ea02000001030000", 592, 2, 328],
  ["030000005e040000ea02000011050000", 592, 2, 328],
  ["030000005e040000ea02000015050000", 592, 2, 328],
  ["030000005e040000ea02000017050000", 592, 2, 328],
  ["050000005e040000200b000013050000", 592, 2, 446],
  ["050000005e040000200b000017050000", 592, 2, 446],
  ["050000005e040000200b000023050000", 592, 2, 446],
  ["050000005e040000220b000017050000", 592, 2, 446],
  ["050000005e040000e002000003090000", 592, 2, 374],
  ["050000005e040000fd02000003090000", 592, 2, 686],
  ["050000005e040000fd02000030110000", 592, 2, 328],
  ["060000005e040000dd02000003020000", 592, 2, 328],
  ["060000005e040000ea0200000b050000", 592, 2, 328],
  ["060000005e040000ea0200000d050000", 592, 2, 328],
  ["060000005e040000ea02000016050000", 592, 2, 328],
  ["050000005e040000e302000002090000", 898, 2, 687],
  ["050000005e040000220b000013050000", 679, 2, 446],
  ["050000005e040000050b000002090000", 899, 2, 687],
  ["030000005e040000120b000001050000", 593, 2, 328],
  ["030000005e040000120b000005050000", 593, 2, 328],
  ["030000005e040000120b000007050000", 593, 2, 600],
  ["030000005e040000120b000009050000", 593, 2, 328],
  ["030000005e040000120b00000d050000", 593, 2, 600],
  ["030000005e040000120b00000f050000", 593, 2, 328],
  ["030000005e040000120b000011050000", 593, 2, 600],
  ["030000005e040000120b000014050000", 593, 2, 600],
  ["030000005e040000120b000015050000", 593, 2, 328],
  ["030000005e040000130b000005050000", 593, 2, 446],
  ["050000005e040000130b000001050000", 593, 2, 446],
  ["050000005e040000130b000005050000", 593, 2, 446],
  ["050000005e040000130b000007050000", 593, 2, 451],
  ["050000005e040000130b000009050000", 593, 2, 451],
  ["050000005e040000130b000011050000", 593, 2, 451],
  ["050000005e040000130b000013050000", 593, 2, 451],
  ["050000005e040000130b000015050000", 593, 2, 451],
  ["050000005e040000130b000017050000", 593, 2, 451],
  ["050000005e040000130b000022050000", 593, 2, 451],
  ["050000005e040000130b000023050000", 593, 2, 451],
  ["060000005e040000120b000007050000", 593, 2, 328],
  ["060000005e040000120b00000b050000", 593, 2, 328],
  ["060000005e040000120b00000d050000", 593, 2, 600],
  ["060000005e040000120b00000f050000", 593, 2, 600],
  ["060000005e040000120b000011050000", 593, 2, 600],
  ["03000000450c00002043000010010000", 900, 2, 95],
  ["05000000172700004431000029010000", 680, 2, 688],
  ["03000000c0160000e105000001010000", 600, 2, 689],
  ["030000005e0400008e02000020010000", 901, 2, 328],
  ["03000000120c0000100e000011010000", 681, 2, 113],
  ["03000000120c0000101e000011010000", 681, 2, 113],
  ["03000000120c0000182e000011010000", 902, 2, 113],
  ["03000000790000002201000011010000", 903, 2, 95],
  ["38653964633230666463343334313533", 4, 3, 690],
  ["36666264316630653965636634386234", 5, 3, 691],
  ["38426974446f20417263616465205374", 904, 3, 692],
  ["61393962646434393836356631636132", 904, 3, 693],
  ["64323139346131306233636562663738", 904, 3, 694],
  ["64643565386136613265663236636564", 904, 3, 693],
  ["33313433353539306634656436353432", 6, 3, 695],
  ["38426974446f20446f67626f6e65204d", 6, 3, 696],
  ["34343439373236623466343934376233", 10, 3, 697],
  ["38426974446f204e4743204d6f646b69", 11, 3, 698],
  ["38426974446f2038426974446f204c69", 905, 3, 699],
  ["30643332373663313263316637356631", 12, 3, 699],
  ["38426974446f204c6974652032000000", 12, 3, 699],
  ["62656331626461363634633735353032", 12, 3, 699],
  ["38393936616436383062666232653338", 13, 3, 700],
  ["38426974446f204c6974652053450000", 13, 3, 699],
  ["39356430616562366466646636643435", 13, 3, 700],
  ["05000000c82d000006500000ffff3f00", 14, 3, 701],
  ["05000000c82d000051060000ffff3f00", 14, 3, 702],
  ["32323161363037623637326438643634", 14, 3, 703],
  ["33656266353630643966653238646264", 14, 3, 704],
  ["38426974446f204d3330204d6f646b69", 14, 3, 703],
  ["39366630663062373237616566353437", 14, 3, 705],
  ["64653533313537373934323436343563", 14, 3, 706],
  ["66356438346136366337386437653934", 14, 3, 707],
  ["66393064393162303732356665666366", 14, 3, 708],
  ["38426974446f204d6963726f2067616d", 15, 3, 709],
  ["61653365323561356263373333643266", 15, 3, 709],
  ["62613137616239666338343866326336", 15, 3, 709],
  ["33663431326134333366393233616633", 16, 3, 696],
  ["38426974446f204e3330204d6f646b69", 16, 3, 696],
  ["05000000c82d000015900000ffff3f00", 18, 3, 710],
  ["05000000c82d000065280000ffff3f00", 18, 3, 711],
  ["38323035343766666239373834336637", 19, 3, 712],
  ["38426974446f204e3634204d6f646b69", 19, 3, 712],
  ["32363135613966656338666638666237", 20, 3, 713],
  ["35363534633333373639386466346631", 20, 3, 713],
  ["38426974446f204e454f47454f204750", 20, 3, 713],
  ["39383963623932353561633733306334", 20, 3, 713],
  ["050000000220000000900000ffff3f00", 22, 3, 714],
  ["050000002038000009000000ffff3f00", 22, 3, 714],
  ["38313433643131656262306631373166", 23, 3, 715],
  ["38326536643339353865323063616339", 23, 3, 715],
  ["38426974446f2050333020636c617373", 23, 3, 715],
  ["35376664343164386333616535333434", 24, 3, 716],
  ["38426974446f2038426974446f205072", 24, 3, 699],
  ["38426974446f2050726f203200000000", 24, 3, 699],
  ["61333362366131643730353063616330", 24, 3, 612],
  ["62373739366537363166326238653463", 24, 3, 717],
  ["38386464613034326435626130396565", 26, 3, 718],
  ["38426974446f2038426974446f205265", 26, 3, 718],
  ["66303230343038613365623964393766", 26, 3, 718],
  ["38426974446f20533330204d6f646b69", 27, 3, 719],
  ["66316462353561376330346462316137", 27, 3, 719],
  ["05000000c82d000000600000ffff3f00", 29, 3, 720],
  ["05000000c82d000000610000ffff3f00", 29, 3, 714],
  ["38426974646f20534633302050726f00", 29, 3, 721],
  ["61623334636338643233383735326439", 30, 3, 722],
  ["05000000c82d000012900000ffff3f00", 31, 3, 723],
  ["05000000c82d000062280000ffff3f00", 31, 3, 723],
  ["38316230613931613964356666353839", 31, 3, 724],
  ["38426974446f20534e3330204d6f646b", 31, 3, 724],
  ["65323563303231646531383162646335", 31, 3, 724],
  ["35383531346263653330306238353131", 906, 3, 725],
  ["05000000c82d000001600000ffff3f00", 32, 3, 710],
  ["05000000c82d000002600000ffff0f00", 33, 3, 726],
  ["36653638656632326235346264663661", 33, 3, 727],
  ["38303232393133383836366330346462", 33, 3, 728],
  ["38346630346135363335366265656666", 33, 3, 700],
  ["38426974446f20534e33302050726f2b", 33, 3, 718],
  ["536f6e7920436f6d707574657220456e", 33, 3, 729],
  ["66306331643531333230306437353936", 33, 3, 700],
  ["050000002028000009000000ffff3f00", 610, 3, 714],
  ["050000003512000020ab000000780f00", 610, 3, 730],
  ["05000000c82d00001b30000000000000", 36, 3, 731],
  ["33666663316164653937326237613331", 39, 3, 732],
  ["38426974646f205a65726f2047616d65", 39, 3, 732],
  ["05000000c82d000018900000ffff0f00", 40, 3, 723],
  ["05000000c82d000030320000ffff0f00", 40, 3, 723],
  ["33663434393362303033616630346337", 40, 3, 733],
  ["34656330626361666438323266633963", 40, 3, 734],
  ["63396666386564393334393236386630", 40, 3, 735],
  ["63633435623263373466343461646430", 40, 3, 736],
  ["32333634613735616163326165323731", 50, 3, 737],
  ["4c696e757820342e31392e3137322077", 611, 3, 738],
  ["417374726f2063697479206d696e6920", 58, 3, 739],
  ["35643263313264386134376362363435", 61, 3, 740],
  ["32353831643566306563643065356239", 62, 3, 741],
  ["4f64696e20436f6e74726f6c6c657200", 907, 3, 742],
  ["32303165626138343962363666346165", 80, 3, 743],
  ["38383337343564366131323064613561", 80, 3, 744],
  ["34313430343161653665353737323365", 620, 3, 745],
  ["4875694a6961204a432d573031550000", 620, 3, 745],
  ["30363230653635633863366338623265", 908, 3, 746],
  ["05000000b404000011240000dfff3f00", 143, 3, 747],
  ["05000000bc20000000550000ffff3f00", 150, 3, 748],
  ["05000000373500001611000000000000", 157, 3, 749],
  ["34323662653333636330306631326233", 909, 3, 170],
  ["35383633353935396534393230616564", 173, 3, 725],
  ["476f6f676c65204c4c43205374616469", 173, 3, 729],
  ["5374616469614e3848532d6532633400", 173, 3, 750],
  ["05000000d6020000e5890000dfff3f00", 910, 3, 751],
  ["05000000d6020000e5890000dfff3f80", 910, 3, 752],
  ["66633030656131663837396562323935", 911, 3, 753],
  ["35623466343433653739346434636330", 193, 3, 754],
  ["484f524920434f2e2c4c54442e203130", 193, 3, 755],
  ["484f524920434f2e2c4c544420205041", 629, 3, 756],
  ["65656436646661313232656661616130", 215, 3, 757],
  ["31303433326562636431653534636633", 218, 3, 754],
  ["32656664353964393561366362333636", 632, 3, 758],
  ["30306539356238653637313730656134", 912, 3, 759],
  ["48797065726b696e2050616400000000", 246, 3, 760],
  ["62333331353131353034386136626636", 246, 3, 760],
  ["31306635363562663834633739396333", 247, 3, 761],
  ["5368616e57616e202020202048797065", 247, 3, 761],
  ["0500000083050000602000000ffe0000", 913, 3, 762],
  ["5553422c322d6178697320382d627574", 635, 3, 763],
  ["64306137363261396266353433303531", 752, 3, 764],
  ["532e542e442e20496e74657261637420", 753, 3, 765],
  ["05000000300f00001201000000780f00", 914, 3, 766],
  ["39656136363638323036303865326464", 915, 3, 743],
  ["63316564383539663166353034616434", 274, 3, 767],
  ["64623163333561643339623235373232", 284, 3, 170],
  ["35623364393661626231343866613337", 286, 3, 768],
  ["4c6f6769746563682047616d65706164", 286, 3, 170],
  ["64396331333230326333313330336533", 286, 3, 170],
  ["39653365373864633935383236363438", 916, 3, 729],
  ["33373336396634316434323337666361", 638, 3, 769],
  ["416d617a6f6e2047616d6520436f6e74", 917, 3, 758],
  ["4c756e612047616d6570616400000000", 917, 3, 170],
  ["30363066623539323534363639323363", 918, 3, 743],
  ["31353762393935386662336365626334", 918, 3, 743],
  ["39623565346366623931666633323530", 918, 3, 767],
  ["6d6179666c617368206c696d69746564", 319, 3, 770],
  ["436f6e74726f6c6c6572000000000000", 322, 3, 771],
  ["65666330633838383061313633326461", 322, 3, 771],
  ["37316565396364386635383230353365", 323, 3, 772],
  ["4875694a696120205553422047616d65", 323, 3, 772],
  ["535a4d792d706f776572204c54442043", 324, 3, 773],
  ["30653962643666303631376438373532", 325, 3, 774],
  ["39346131396233376535393665363161", 326, 3, 775],
  ["31323564663862633234646330373138", 919, 3, 776],
  ["37333564393261653735306132613061", 919, 3, 772],
  ["64363363336633363736393038313464", 919, 3, 777],
  ["33323763323132376537376266393366", 328, 3, 778],
  ["30306461613834333439303734316539", 920, 3, 779],
  ["32386235353630393033393135613831", 783, 3, 741],
  ["4d4f42415041442050726f2d48440000", 336, 3, 725],
  ["4d4f435554452d303533582d4d35312d", 785, 3, 729],
  ["33343361376163623438613466616531", 337, 3, 690],
  ["39306635663061636563316166303966", 337, 3, 690],
  ["7573622067616d657061642020202020", 359, 3, 250],
  ["65346535636333663931613264643164", 921, 3, 780],
  ["33346566643039343630376565326335", 364, 3, 781],
  ["35313531613435623366313835326238", 364, 3, 781],
  ["4a6f792d436f6e20284c290000000000", 364, 3, 782],
  ["38383665633039363066383334653465", 365, 3, 783],
  ["39363561613936303237333537383931", 365, 3, 783],
  ["39373064396565646338333134303131", 365, 3, 784],
  ["4a6f792d436f6e202852290000000000", 365, 3, 785],
  ["050000007e05000009200000ffff0f00", 366, 3, 786],
  ["31316661666466633938376335383661", 366, 3, 787],
  ["34323437396534643531326161633738", 366, 3, 788],
  ["50726f20436f6e74726f6c6c65720000", 366, 3, 789],
  ["36326533353166323965623661303933", 368, 3, 790],
  ["4e363420436f6e74726f6c6c65720000", 368, 3, 790],
  ["534e455320436f6e74726f6c6c657200", 369, 3, 791],
  ["64623863346133633561626136366634", 369, 3, 791],
  ["050000005509000003720000cf7f3f00", 370, 3, 792],
  ["050000005509000010720000ffff3f00", 370, 3, 792],
  ["050000005509000014720000df7f3f00", 370, 3, 751],
  ["050000005509000014720000df7f3f80", 370, 3, 752],
  ["37336435666338653565313731303834", 370, 3, 792],
  ["4e564944494120436f72706f72617469", 370, 3, 792],
  ["61363931656135336130663561616264", 370, 3, 792],
  ["39383335313438623439373538343266", 384, 3, 793],
  ["4f5559412047616d6520436f6e74726f", 384, 3, 794],
  ["506572666f726d616e63652044657369", 922, 3, 795],
  ["61653962353232366130326530363061", 923, 3, 796],
  ["32666633663735353234363064386132", 409, 3, 797],
  ["050000004c05000068020000dfff3f00", 410, 3, 170],
  ["536f6e7920504c415953544154494f4e", 410, 3, 729],
  ["61363034663839376638653463633865", 410, 3, 690],
  ["66366539656564653432353139356536", 410, 3, 170],
  ["66383132326164626636313737373037", 410, 3, 170],
  ["050000004c050000c405000000783f00", 411, 3, 741],
  ["050000004c050000c4050000fffe3f00", 411, 3, 798],
  ["050000004c050000c4050000fffe3f80", 411, 3, 799],
  ["050000004c050000c4050000ffff3f00", 411, 3, 741],
  ["050000004c050000cc090000fffe3f00", 411, 3, 741],
  ["050000004c050000cc090000ffff3f00", 411, 3, 741],
  ["30303839663330346632363232623138", 411, 3, 800],
  ["31326235383662333266633463653332", 411, 3, 801],
  ["31373231336561636235613666323035", 411, 3, 729],
  ["31663838336334393132303338353963", 411, 3, 802],
  ["34613139376634626133336530386430", 411, 3, 725],
  ["35643031303033326130316330353564", 411, 3, 798],
  ["37626233336235343937333961353732", 411, 3, 725],
  ["37626464343430636562316661643863", 411, 3, 725],
  ["38393161636261653636653532386639", 411, 3, 725],
  ["63313733393535663339656564343962", 411, 3, 725],
  ["63393662363836383439353064663939", 411, 3, 170],
  ["65366465656364636137653363376531", 411, 3, 743],
  ["66613532303965383534396638613230", 411, 3, 803],
  ["050000004c050000e60c0000fffe3f00", 413, 3, 804],
  ["050000004c050000e60c0000fffe3f80", 413, 3, 805],
  ["050000004c050000e60c0000ffff3f00", 413, 3, 741],
  ["32346465346533616263386539323932", 413, 3, 729],
  ["32633532643734376632656664383733", 413, 3, 803],
  ["37363764353731323963323639666565", 413, 3, 803],
  ["61303162353165316365336436343139", 413, 3, 806],
  ["64336263393933626535303339616332", 924, 3, 807],
  ["36626666353861663864336130363137", 925, 3, 170],
  ["05000000f8270000bf0b0000ffff3f00", 445, 3, 741],
  ["62653861643333663663383332396665", 445, 3, 808],
  ["050000003215000005070000ffff3f00", 449, 3, 170],
  ["050000003215000007070000ffff3f00", 449, 3, 170],
  ["050000003215000000090000bf7f3f00", 453, 3, 809],
  ["5a6869587520526574726f2042697420", 926, 3, 810],
  ["32417865732031314b6579732047616d", 927, 3, 732],
  ["36313938306539326233393732613361", 927, 3, 732],
  ["526574726f466c616720576972656420", 455, 3, 811],
  ["61343739353764363165343237303336", 455, 3, 812],
  ["526574726f696420506f636b65742043", 928, 3, 813],
  ["582d426f7820436f6e74726f6c6c6572", 928, 3, 814],
  ["64633735616665613536653363336132", 928, 3, 815],
  ["38653130373365613538333235303036", 929, 3, 715],
  ["64363363336633363736393038313463", 930, 3, 816],
  ["37393234373533633333323633646531", 461, 3, 817],
  ["5365616c6965436f6d707574696e6720", 461, 3, 817],
  ["526574726f5553422e636f6d20534e45", 931, 3, 818],
  ["64643037633038386238303966376137", 931, 3, 818],
  ["37656564346533643138636436356230", 932, 3, 819],
  ["36363537303435333566386638366333", 495, 3, 820],
  ["53616d73756e672047616d6520506164", 495, 3, 820],
  ["66386565396238363534313863353065", 501, 3, 821],
  ["32383165316333383766336338373261", 933, 3, 822],
  ["38613865396530353338373763623431", 933, 3, 823],
  ["61316232336262373631343137633631", 933, 3, 822],
  ["30353835333338613130373363646337", 934, 3, 728],
  ["66386262366536653765333235343634", 934, 3, 737],
  ["66633132393363353531373465633064", 934, 3, 728],
  ["62653761636366393366613135366338", 935, 3, 700],
  ["38376662666661636265313264613039", 936, 3, 824],
  ["5346432f555342205061640000000000", 937, 3, 824],
  ["5553422047616d657061642000000000", 517, 3, 825],
  ["62653335326261303663356263626339", 521, 3, 826],
  ["536f6e7920496e746572616374697665", 522, 3, 827],
  ["576972656c65737320436f6e74726f6c", 522, 3, 729],
  ["63303964303462366136616266653561", 938, 3, 828],
  ["63376637643462343766333462383235", 939, 3, 829],
  ["0500000011010000201400000f7e0f00", 667, 3, 830],
  ["35306436396437373135383665646464", 668, 3, 831],
  ["33313930373536613937326534303931", 543, 3, 832],
  ["54475a20436f6e74726f6c6c65720000", 551, 3, 690],
  ["62363434353532386238336663643836", 551, 3, 690],
  ["37323236633763666465316365313236", 552, 3, 833],
  ["38346162326232346533316164363336", 553, 3, 834],
  ["050000004f0400000ed00000fffe3f00", 556, 3, 835],
  ["5477696e20555342204a6f7973746963", 940, 3, 836],
  ["05000000de2800000511000001000000", 892, 3, 837],
  ["05000000de2800000611000001000000", 892, 3, 837],
  ["30623739343039643830333266346439", 892, 3, 838],
  ["31643365666432386133346639383937", 892, 3, 838],
  ["30386438313564306161393537333663", 941, 3, 839],
  ["33333034646336346339646538643633", 941, 3, 839],
  ["050000005e0400008e02000000783f00", 587, 3, 741],
  ["30396232393162346330326334636566", 587, 3, 840],
  ["38313038323730383864666463383533", 587, 3, 840],
  ["58626f782033363020576972656c6573", 587, 3, 729],
  ["65353331386662343338643939643636", 587, 3, 840],
  ["65613532386633373963616462363038", 587, 3, 840],
  ["47656e6572696320582d426f78207061", 591, 3, 841],
  ["4d6963726f736f667420582d426f7820", 591, 3, 841],
  ["64633436313965656664373634323364", 591, 3, 842],
  ["050000005e04000091020000ff073f00", 592, 3, 843],
  ["050000005e04000091020000ff073f80", 592, 3, 844],
  ["050000005e040000e002000000783f00", 592, 3, 741],
  ["050000005e040000e00200000ffe3f00", 592, 3, 845],
  ["050000005e040000e00200000ffe3f80", 592, 3, 846],
  ["050000005e040000e0020000ffff3f00", 592, 3, 847],
  ["050000005e040000e0020000ffff3f80", 592, 3, 848],
  ["050000005e040000ea02000000783f00", 592, 3, 741],
  ["050000005e040000fd020000ff7f3f00", 592, 3, 741],
  ["050000005e040000fd020000ffff3f00", 592, 3, 170],
  ["33356661323266333733373865656366", 592, 3, 170],
  ["34356136633366613530316338376136", 592, 3, 849],
  ["35623965373264386238353433656138", 592, 3, 170],
  ["36616131643361333337396261666433", 592, 3, 725],
  ["58626f7820576972656c65737320436f", 592, 3, 729],
  ["65316262316265373335666131623538", 592, 3, 850],
  ["050000005e040000000b000000783f00", 679, 3, 851],
  ["050000005e040000000b000000783f80", 679, 3, 741],
  ["050000005e040000050b0000ffff3f00", 679, 3, 852],
  ["050000005e040000120b000000783f00", 593, 3, 851],
  ["050000005e040000120b000000783f80", 593, 3, 853],
  ["050000005e040000130b0000ffff3f00", 593, 3, 853],
  ["65633038363832353634653836396239", 593, 3, 729],
  ["050000001727000044310000ffff3f00", 680, 3, 854],
  ["05000000ac0500000100000000006d01", 942, 4, 855],
  ["05000000ac050000010000004f066d01", 942, 4, 855],
  ["05000000ac05000001000000cf076d01", 942, 4, 856],
  ["05000000ac05000001000000df076d01", 942, 4, 857],
  ["05000000ac05000001000000ff076d01", 942, 4, 495],
  ["05000000ac0500000200000000006d02", 942, 4, 858],
  ["05000000ac050000020000004f066d02", 942, 4, 858],
  ["05000000ac05000004000000a8986d04", 15, 4, 859],
  ["05000000ac05000004000000fd216d04", 24, 4, 860],
  ["05000000ac05000004000000209f6d04", 943, 4, 861],
  ["05000000ac050000040000003b8a6d04", 944, 4, 861],
  ["050000008a35000003010000ff070000", 64, 4, 862],
  ["050000008a35000004010000ff070000", 64, 4, 862],
  ["4d466947616d65706164010000000000", 945, 4, 863],
  ["4d466947616d65706164020000000000", 946, 4, 864],
  ["050000007e050000062000000f060000", 364, 4, 865],
  ["050000007e050000062000004f060000", 364, 4, 866],
  ["050000007e05000008200000df070000", 947, 4, 867],
  ["050000007e0500000e200000df070000", 947, 4, 867],
  ["050000007e050000072000000f060000", 365, 4, 865],
  ["050000007e050000072000004f060000", 365, 4, 868],
  ["050000007e05000009200000df870000", 366, 4, 869],
  ["050000007e05000009200000ff870000", 366, 4, 870],
  ["05000000ac050000040000008e586d04", 948, 4, 871],
  ["05000000ac050000040000000eb86d04", 949, 4, 872],
  ["050000004c050000cc090000df070000", 411, 4, 857],
  ["050000004c050000cc090000df870001", 411, 4, 857],
  ["050000004c050000cc090000ff070000", 411, 4, 495],
  ["050000004c050000cc090000ff870001", 411, 4, 873],
  ["050000004c050000cc090000ff876d01", 411, 4, 874],
  ["050000004c050000e60c0000df870000", 413, 4, 875],
  ["050000004c050000e60c0000ff870000", 413, 4, 873],
  ["05000000ac0500000300000000006d03", 950, 4, 876],
  ["05000000ac0500000300000043006d03", 950, 4, 876],
  ["05000000de2800000511000001000000", 892, 4, 837],
  ["05000000de2800000611000001000000", 892, 4, 837],
  ["050000005e040000050b0000df070001", 951, 4, 877],
  ["050000005e040000050b0000ff070001", 951, 4, 878],
  ["050000005e040000e0020000df070000", 592, 4, 857],
  ["050000005e040000e0020000ff070000", 592, 4, 495],
  ["050000005e040000130b0000df870001", 593, 4, 879],
  ["050000005e040000130b0000ff870001", 593, 4, 874]
];
var SDL_DATABASE = {
  meta: SDL_DB_META,
  platforms: SDL_DB_PLATFORMS,
  names: SDL_DB_NAMES,
  maps: SDL_DB_MAPS,
  rows: SDL_DB_ROWS
};

// source/actions/actions.js
var ACTION_MAPPING_MARK = /* @__PURE__ */ Symbol("luxPad.actionMapping");
function normalizeActionInputs(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) return [...value];
  throw new Error("Action mappings must be an input name or an array of input names");
}
function createActionMapping(definition) {
  if (typeof definition !== "object" || definition === null || Array.isArray(definition))
    throw new Error("Action mapping must be an object");
  const entries = Object.entries(definition);
  if (entries.length === 0) throw new Error("Action mapping must contain at least one action");
  const normalized = {};
  for (const [action, value] of entries) {
    if (!action) throw new Error("Action names must be non-empty strings");
    const inputs = normalizeActionInputs(value);
    if (inputs.length === 0) throw new Error(`Action "${action}" must map to at least one input`);
    for (const input of inputs) {
      if (!isCanonicalInput(input) && !Object.prototype.hasOwnProperty.call(ACTION_STICK_ALIASES, input))
        throw new Error(`Unknown input "${input}" in action "${action}"`);
    }
    normalized[action] = Object.freeze(inputs);
  }
  Object.defineProperty(normalized, ACTION_MAPPING_MARK, { value: true, enumerable: false });
  return Object.freeze(normalized);
}
function evaluatedInput(controller, input) {
  if (Object.prototype.hasOwnProperty.call(ACTION_STICK_ALIASES, input)) return controller.sticks[input === "leftStick" ? "left" : "right"];
  if (isDigitalInput(input)) return controller.buttons[input];
  if (isTriggerInput(input)) return controller.triggers[input];
  if (isStickAxisInput(input)) {
    const side = input.startsWith("left") ? "left" : "right";
    const axis3 = input.endsWith("X") ? "x" : "y";
    return controller.sticks[side][axis3];
  }
  return false;
}
function actionValue(controller, inputs) {
  if (inputs.length === 1) return evaluatedInput(controller, inputs[0]);
  if (inputs.every(isTriggerInput)) {
    let max = 0;
    for (const input of inputs) {
      const value = controller.triggers[input];
      if (value > max) max = value;
    }
    return max;
  }
  for (const input of inputs) {
    const value = evaluatedInput(controller, input);
    if (typeof value === "boolean" && value) return true;
    if (typeof value === "number" && Math.abs(value) > 0.5) return true;
    if (value && typeof value === "object" && Math.hypot(value.x ?? 0, value.y ?? 0) > 0.2) return true;
  }
  return false;
}
function mapController(controller, definition) {
  if (typeof controller !== "object" || controller === null)
    throw new Error("Expected a Lux controller");
  const mapping = definition?.[ACTION_MAPPING_MARK] ? definition : createActionMapping(definition);
  const actions = new Proxy(
    {},
    {
      get(target, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        if (!Object.prototype.hasOwnProperty.call(mapping, property)) return void 0;
        return actionValue(controller, mapping[property]);
      },
      has(target, property) {
        return Object.prototype.hasOwnProperty.call(mapping, property);
      },
      ownKeys() {
        return Object.keys(mapping);
      },
      getOwnPropertyDescriptor(target, property) {
        if (Object.prototype.hasOwnProperty.call(mapping, property))
          return { enumerable: true, configurable: true };
        return void 0;
      }
    }
  );
  return new Proxy(
    {},
    {
      get(target, property) {
        if (typeof property === "symbol" || property === "then") return void 0;
        if (property === "actions") return actions;
        if (property === "controller" || property === "luxController") return controller;
        return controller[property];
      },
      has(target, property) {
        return property === "actions" || property in controller;
      },
      ownKeys() {
        return [.../* @__PURE__ */ new Set([...Reflect.ownKeys(controller), "actions"])];
      },
      getOwnPropertyDescriptor(target, property) {
        if (property === "actions") return { enumerable: true, configurable: true };
        return Object.getOwnPropertyDescriptor(controller, property);
      }
    }
  );
}
var mapActions = mapController;

// source/remap/profile.js
var import_sandhands2 = __toESM(require_Sandhands(), 1);
var PROFILE_VERSION = 1;
var PROFILE_FORMAT = {
  version: Number,
  device: Object,
  overrides: Object
};
var DEVICE_FORMAT = {
  id: String,
  name: String,
  type: String,
  platform: String,
  fingerprint: String
};
function profileErrors(profile) {
  const errors = [];
  if (typeof profile !== "object" || profile === null || Array.isArray(profile)) {
    return ["Profile must be an object"];
  }
  if (!(0, import_sandhands2.valid)(profile, PROFILE_FORMAT, { strict: false })) {
    errors.push("Profile must contain version, device and overrides");
    return errors;
  }
  if (profile.version !== PROFILE_VERSION) errors.push(`Unsupported profile version: ${profile.version}`);
  if (typeof profile.device !== "object" || profile.device === null || Array.isArray(profile.device)) {
    errors.push("Profile device must be an object");
  } else {
    if (!(0, import_sandhands2.valid)(profile.device, DEVICE_FORMAT, { strict: false, allOptional: true }))
      errors.push("Profile device fields have invalid types");
    for (const key of ["vendor", "product"]) {
      if (profile.device[key] !== void 0 && profile.device[key] !== null && typeof profile.device[key] !== "string")
        errors.push(`Profile device.${key} must be a string or null`);
    }
    if (typeof profile.device.fingerprint !== "string" || profile.device.fingerprint.length === 0)
      errors.push("Profile device.fingerprint must be a non-empty string");
  }
  if (typeof profile.overrides !== "object" || profile.overrides === null || Array.isArray(profile.overrides)) {
    errors.push("Profile overrides must be an object");
  } else {
    for (const [input, binding] of Object.entries(profile.overrides)) {
      if (!isCanonicalInput(input)) {
        errors.push(`Unknown canonical input in profile: ${input}`);
        continue;
      }
      const error = bindingError(binding);
      if (error) errors.push(`${input}: ${error}`);
    }
  }
  return errors;
}
function assertValidProfile(profile) {
  const errors = profileErrors(profile);
  if (errors.length > 0) throw new Error(`Invalid profile: ${errors.join("; ")}`);
  return profile;
}
function createProfile(device, overrides = {}) {
  const profile = {
    version: PROFILE_VERSION,
    device: { ...device },
    overrides: {}
  };
  for (const [input, binding] of Object.entries(overrides)) {
    profile.overrides[input] = binding === null ? null : cloneBinding(binding);
  }
  assertValidProfile(profile);
  return profile;
}
function parseProfile(input) {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch (error) {
      throw new Error("Invalid profile JSON");
    }
  }
  assertValidProfile(value);
  const device = {};
  for (const key of ["id", "name", "type", "vendor", "product", "platform", "fingerprint"]) {
    if (value.device[key] !== void 0 && value.device[key] !== null) device[key] = value.device[key];
  }
  const overrides = {};
  for (const [name, binding] of Object.entries(value.overrides)) {
    overrides[name] = binding === null ? null : { ...binding };
  }
  return { version: PROFILE_VERSION, device, overrides };
}
function serializeProfile(profile) {
  return JSON.stringify(parseProfile(profile));
}
function applyProfile(controller, profile) {
  const internal = getControllerInternal(controller);
  if (!internal) throw new Error("Expected a Lux controller proxy");
  const normalized = parseProfile(profile);
  internal.replaceOverrides(normalized.overrides);
  return normalized;
}
function emptyStore() {
  return { version: 1, profiles: {} };
}
function createProfileStore(options = {}) {
  const key = options.key ?? "lux-pad-profiles";
  const storage = options.storage ?? globalThis.localStorage;
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function")
    throw new Error("Profile storage requires getItem and setItem methods");
  const readStore = () => {
    const raw = storage.getItem(key);
    if (!raw) return emptyStore();
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === 1 && typeof parsed.profiles === "object" && parsed.profiles !== null)
        return { version: 1, profiles: { ...parsed.profiles } };
    } catch (error) {
    }
    return emptyStore();
  };
  const writeStore = (store) => {
    storage.setItem(key, JSON.stringify(store));
  };
  const save = (profile) => {
    const normalized = parseProfile(profile);
    const store = readStore();
    store.profiles[normalized.device.fingerprint] = normalized;
    writeStore(store);
    return normalized;
  };
  const load = (fingerprint) => {
    if (typeof fingerprint !== "string" || fingerprint.length === 0) return null;
    const store = readStore();
    const profile = store.profiles[fingerprint];
    if (!profile) return null;
    try {
      return parseProfile(profile);
    } catch (error) {
      return null;
    }
  };
  const loadForController = (controller) => {
    const internal = getControllerInternal(controller);
    if (!internal) return null;
    return load(internal.getFingerprintKey());
  };
  const remove = (fingerprint) => {
    const store = readStore();
    if (!Object.prototype.hasOwnProperty.call(store.profiles, fingerprint)) return false;
    delete store.profiles[fingerprint];
    writeStore(store);
    return true;
  };
  const list = () => {
    const store = readStore();
    const profiles = [];
    for (const profile of Object.values(store.profiles)) {
      try {
        profiles.push(parseProfile(profile));
      } catch (error) {
      }
    }
    return profiles;
  };
  const clear = () => writeStore(emptyStore());
  return { save, load, loadForController, remove, list, clear, key };
}

// source/remap/capture.js
function ignoredBy(binding, ignored) {
  for (const candidate of ignored) {
    if (!candidate) continue;
    if (candidate.type === binding.type && candidate.index === binding.index) {
      if (binding.type !== "axis") return true;
      if (candidate.sign === void 0 || binding.sign === void 0 || candidate.sign === binding.sign) return true;
    }
  }
  return false;
}
function schedulePoll(callback, pollInterval, options) {
  const raf = typeof options.requestAnimationFrame === "function" && options.requestAnimationFrame || (typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null);
  if (raf) {
    let cancelled = false;
    let handle = raf(() => {
      if (!cancelled) callback();
    });
    return () => {
      cancelled = true;
      const cancel = typeof options.cancelAnimationFrame === "function" && options.cancelAnimationFrame || (typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame.bind(globalThis) : null);
      if (cancel) cancel(handle);
    };
  }
  const timer = setTimeout(callback, pollInterval);
  return () => clearTimeout(timer);
}
function createRemapSession(controller, options = {}) {
  const internal = getControllerInternal(controller);
  if (!internal) throw new Error("Expected a Lux controller proxy");
  const pollInterval = Number.isFinite(options.pollInterval) ? Math.max(1, options.pollInterval) : 16;
  const captureNext = (captureOptions) => {
    const config = captureOptions ?? {};
    const threshold = Number.isFinite(config.threshold) ? config.threshold : 0.5;
    const timeout = Number.isFinite(config.timeout) ? config.timeout : 0;
    const signal = config.signal ?? null;
    const ignored = Array.isArray(config.ignore) ? config.ignore : [];
    if (signal?.aborted) return Promise.reject(abortError());
    internal.sample(true);
    const baseline = internal.getRaw();
    if (!baseline) return Promise.reject(new Error("Controller is not connected"));
    return new Promise((resolve, reject) => {
      let settled = false;
      let cancelPoll = null;
      let timer = null;
      const cleanup = () => {
        if (cancelPoll) cancelPoll();
        cancelPoll = null;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      };
      const finishResolve = (binding) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(binding);
      };
      const finishReject = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onAbort = signal ? () => finishReject(abortError()) : null;
      if (signal && onAbort) signal.addEventListener("abort", onAbort, { once: true });
      if (timeout > 0) {
        timer = setTimeout(() => {
          const error = new Error(`Timed out after ${timeout / 1e3} seconds waiting for input`);
          error.name = "TimeoutError";
          finishReject(error);
        }, timeout);
      }
      const poll = () => {
        if (settled) return;
        internal.sample(true);
        const raw = internal.getRaw();
        if (!raw) {
          finishReject(new Error("Controller disconnected while waiting for input"));
          return;
        }
        const baseButtons = baseline.buttons ?? [];
        const rawButtons = raw.buttons ?? [];
        const buttonCount = Math.max(baseButtons.length, rawButtons.length);
        for (let index = 0; index < buttonCount; index++) {
          const current = rawButtons[index] ?? { pressed: false, value: 0 };
          const base = baseButtons[index] ?? { pressed: false, value: 0 };
          if (current.pressed && !base.pressed) {
            const binding = { type: "button", index };
            if (!ignoredBy(binding, ignored)) {
              finishResolve(binding);
              return;
            }
          }
        }
        const baseAxes = baseline.axes ?? [];
        const rawAxes = raw.axes ?? [];
        const axisCount = Math.max(baseAxes.length, rawAxes.length);
        let best = null;
        for (let index = 0; index < axisCount; index++) {
          const current = readRawAxis(raw, index);
          const base = readRawAxis(baseline, index);
          const delta = Math.abs(current - base);
          const baselineActive = Math.abs(base) >= threshold * 0.75;
          const active = Math.abs(current) >= threshold;
          if (!active) continue;
          if (baselineActive && Math.sign(current) === Math.sign(base) && delta < threshold) continue;
          if (delta < Math.min(0.25, threshold * 0.5)) continue;
          const candidate = {
            type: "axis",
            index,
            sign: current >= 0 ? 1 : -1,
            value: current
          };
          if (ignoredBy(candidate, ignored)) continue;
          if (!best || Math.abs(current) > Math.abs(best.value)) best = candidate;
        }
        if (best) {
          finishResolve({ type: "axis", index: best.index, sign: best.sign });
          return;
        }
        cancelPoll = schedulePoll(poll, pollInterval, options);
      };
      cancelPoll = schedulePoll(poll, pollInterval, options);
    });
  };
  const bindingForCanonical = (input, rawBinding, bindOptions = {}) => {
    if (!isCanonicalInput(input)) throw new Error(`Unknown canonical input: ${String(input)}`);
    const error = bindingError(rawBinding);
    if (error) throw new Error(error);
    const binding = normalizeBinding(rawBinding, input);
    if (bindOptions.min !== void 0) binding.min = bindOptions.min;
    if (bindOptions.max !== void 0) binding.max = bindOptions.max;
    return binding;
  };
  const bindCanonical = (input, binding, bindOptions = {}) => {
    if (!isCanonicalInput(input)) throw new Error(`Unknown canonical input: ${String(input)}`);
    if (binding === null) {
      internal.setOverride(input, null);
      return { input, binding: null, conflicts: [] };
    }
    const error = bindingError(binding);
    if (error) throw new Error(error);
    const normalized = normalizeBinding(binding, input);
    const onConflict = bindOptions.onConflict ?? "replace";
    const mapping = internal.getMapping();
    const conflicts = ALL_CANONICAL_INPUTS.filter(
      (other) => other !== input && bindingsConflict(normalized, mapping[other])
    );
    if (conflicts.length > 0 && onConflict === "error")
      throw new Error(`Binding conflicts with: ${conflicts.join(", ")}`);
    if (conflicts.length > 0 && onConflict !== "keep") {
      const previousBinding = mapping[input] ? cloneBinding(mapping[input]) : null;
      conflicts.forEach((conflict, index) => {
        if (onConflict === "swap" && index === 0) internal.setOverride(conflict, previousBinding);
        else internal.setOverride(conflict, null);
      });
    }
    internal.setOverride(input, normalized);
    return { input, binding: cloneBinding(normalized), conflicts };
  };
  const captureAndBind = async (input, captureOptions = {}) => {
    const rawBinding = await captureNext(captureOptions);
    const binding = bindingForCanonical(input, rawBinding, captureOptions);
    const result = bindCanonical(input, binding, captureOptions);
    return { ...result, rawBinding };
  };
  const unbindCanonical = (input) => {
    if (!isCanonicalInput(input)) throw new Error(`Unknown canonical input: ${String(input)}`);
    internal.setOverride(input, null);
    return { input, binding: null };
  };
  const resetCanonical = (input) => {
    if (!isCanonicalInput(input)) throw new Error(`Unknown canonical input: ${String(input)}`);
    return internal.removeOverride(input);
  };
  const toProfile = () => createProfile(internal.getDeviceInfo(), internal.getOverrides());
  const applyProfileToSession = (profile) => {
    const normalized = parseProfile(profile);
    internal.replaceOverrides(normalized.overrides);
    return normalized;
  };
  const runRemapWizard = async (targets, wizardOptions = {}) => {
    if (!Array.isArray(targets)) throw new Error("Remap targets must be an array");
    const results = [];
    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      const input = typeof target === "string" ? target : target?.input;
      if (!isCanonicalInput(input)) throw new Error(`Unknown remap target: ${String(input)}`);
      const label = typeof target === "object" && target?.label ? target.label : input;
      if (typeof wizardOptions.onProgress === "function")
        wizardOptions.onProgress({ phase: "capture", input, label, index, total: targets.length });
      try {
        const bound = await captureAndBind(input, wizardOptions);
        results.push(bound);
        if (typeof wizardOptions.onBound === "function") wizardOptions.onBound(bound);
      } catch (error) {
        if (error?.name === "TimeoutError" && wizardOptions.skipOnTimeout) {
          const skipped = { input, skipped: true };
          results.push(skipped);
          if (typeof wizardOptions.onBound === "function") wizardOptions.onBound(skipped);
          continue;
        }
        throw error;
      }
    }
    return results;
  };
  return {
    controller,
    captureNext,
    bindingForCanonical,
    bindCanonical,
    captureAndBind,
    unbindCanonical,
    resetCanonical,
    resetAll: () => internal.resetOverrides(),
    getBindings: () => internal.getMapping(),
    getOverrides: () => internal.getOverrides(),
    toProfile,
    applyProfile: applyProfileToSession,
    runRemapWizard
  };
}

// source/core.js
function createLuxPad2(options = {}) {
  const normalized = typeof options === "object" && options !== null && !Array.isArray(options) ? options : {};
  const customDefinitions = normalizeDefinitions(normalized.definitions);
  return createLuxPad({
    ...normalized,
    definitions: [...customDefinitions, ...BUILTIN_DEFINITIONS]
  });
}

// source/index.js
function createLuxPad3(options = {}) {
  const normalized = typeof options === "object" && options !== null && !Array.isArray(options) ? options : {};
  const customDefinitions = normalizeDefinitions(normalized.definitions);
  const database = normalized.database !== void 0 ? normalized.database : SDL_DATABASE;
  return createLuxPad({
    ...normalized,
    database,
    definitions: [...customDefinitions, ...BUILTIN_DEFINITIONS]
  });
}
export {
  ALL_CANONICAL_INPUTS,
  ANALOG_INPUTS,
  BUILTIN_DEFINITIONS,
  DIGITAL_INPUTS,
  PROFILE_VERSION,
  SDL_DATABASE,
  SDL_DB_META,
  SDL_TO_CANONICAL,
  STANDARD_MAPPING,
  STICK_AXIS_INPUTS,
  TRIGGER_INPUTS,
  applyProfile,
  assertValidProfile,
  bindingError,
  bindingsConflict,
  createActionMapping,
  createLuxPad2 as createCoreLuxPad,
  createFingerprint,
  createLuxPad3 as createLuxPad,
  createProfile,
  createProfileStore,
  createRemapSession,
  deepEqual,
  detectPlatform,
  evaluateInput,
  generateCompactDatabase,
  inputKind,
  isBinding,
  isCanonicalInput,
  mapActions,
  mapController,
  normalizeBinding,
  normalizeControllerName,
  normalizeDatabase,
  normalizeDefinitions,
  parseControllerDefinitions,
  parseGameControllerDB,
  parseGamepadId,
  parseMappingDatabase,
  parseMappingString,
  parseProfile,
  parseSDLToken,
  profileErrors,
  resolveSdlMapping,
  serializeMappingDatabase,
  serializeProfile
};
