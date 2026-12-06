/*
 * Copyright 2025 The Yorkie Authors. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { CharStreams, CommonTokenStream } from 'antlr4ts';
import { ParseTreeWalker } from 'antlr4ts/tree';
import { YorkieSchemaLexer } from '../antlr/YorkieSchemaLexer';
import { YorkieSchemaListener } from '../antlr/YorkieSchemaListener';
import {
  ArrayTypeContext,
  LiteralContext,
  PrimitiveTypeContext,
  PropertySignatureContext,
  TreeNodeDefContext,
  TreeNodePropContext,
  TypeAliasDeclarationContext,
  TypeReferenceContext,
  YorkieSchemaParser,
  YorkieTypeContext,
} from '../antlr/YorkieSchemaParser';

/**
 * `Rule` represents a rule for a field in the schema.
 */
export type Rule =
  | PrimitiveRule
  | ObjectRule
  | ArrayRule
  | YorkieTypeRule
  | EnumRule;
export type PrimitiveType =
  | 'boolean'
  | 'integer'
  | 'double'
  | 'long'
  | 'string'
  | 'date'
  | 'bytes'
  | 'null';
export type YorkieType =
  | 'yorkie.Text'
  | 'yorkie.Tree'
  | 'yorkie.Counter'
  | 'yorkie.Object'
  | 'yorkie.Array';
export type RuleType =
  | 'object'
  | 'array'
  | 'union'
  | 'enum'
  | 'null'
  | PrimitiveType
  | YorkieType;

export type RuleBase = {
  path: string;
  type: RuleType;
};

export type PrimitiveRule = {
  type: PrimitiveType;
} & RuleBase;

export type ObjectRule = {
  type: 'object';
  properties: Array<string>;
  optional?: Array<string>;
} & RuleBase;

export type ArrayRule = {
  type: 'array';
  items?: {
    type: string;
    properties?: Array<string>;
  };
} & RuleBase;

export type TreeNodeRule = {
  nodeType: string;
  content?: string;
  marks?: string;
  group?: string;
  /**
   * `tableRole` ("table", "row" or "cell") and `scoped` are read by the view
   * schema of a FlatTree; the project schema validator ignores them.
   */
  tableRole?: string;
  scoped?: boolean;
};

export type YorkieTypeRule = {
  type: YorkieType;
  treeNodes?: Array<TreeNodeRule>;
} & RuleBase;

export type EnumRule = {
  type: 'enum';
  values: Array<string | number | boolean>;
} & RuleBase;

// Internal types for building
type TypeDefinition =
  | {
      kind: 'primitive';
      primitiveType: PrimitiveType;
    }
  | {
      kind: 'yorkie';
      yorkieType: YorkieType;
      treeNodes?: Array<TreeNodeRule>;
    }
  | {
      kind: 'object';
      properties: Array<PropertyDefinition>;
    }
  | {
      kind: 'array';
      itemType: TypeDefinition;
    }
  | {
      kind: 'reference';
      typeName: string;
    }
  | {
      kind: 'union';
      values: Array<string | number | boolean>;
    };

type PropertyDefinition = {
  name: string;
  type: TypeDefinition;
  optional: boolean;
};

/**
 * `RulesetBuilder` is a visitor that builds a ruleset from the given schema.
 */
export class RulesetBuilder implements YorkieSchemaListener {
  private typeDefinitions: Map<string, TypeDefinition> = new Map();
  private currentTypeName: string | undefined = undefined;
  private currentProperty: PropertyDefinition | undefined = undefined;
  private typeStack: Array<TypeDefinition> = [];
  private propertyStack: Array<Array<PropertyDefinition>> = [];
  private currentProperties: Array<PropertyDefinition> = [];
  private unionContext:
    | { values: Array<string | number | boolean> }
    | undefined = undefined;
  private treeNodes: Array<TreeNodeRule> = [];
  private currentTreeNodeProps: TreeNodeRule | undefined = undefined;

  /**
   * `enterTypeAliasDeclaration` is called when entering a type alias declaration.
   */
  enterTypeAliasDeclaration(ctx: TypeAliasDeclarationContext) {
    this.currentTypeName = ctx.Identifier().text;
    this.currentProperties = [];
    this.unionContext = undefined;
  }

  /**
   * `exitArrayType` is called when exiting an array type.
   */
  exitArrayType(ctx: ArrayTypeContext) {
    const hasArrayBrackets = ctx.children?.some(
      (child) => child.text === '[' || child.text === ']',
    );
    const hasArrayKeyword = ctx.children?.some(
      (child) => child.text === 'Array',
    );

    if ((hasArrayBrackets || hasArrayKeyword) && this.typeStack.length > 0) {
      const elementType = this.typeStack.pop()!;
      this.typeStack.push({
        kind: 'array',
        itemType: elementType,
      });
    }
  }

  /**
   * `exitTypeAliasDeclaration` is called when exiting a type alias declaration.
   */
  exitTypeAliasDeclaration() {
    if (this.currentTypeName && this.typeStack.length > 0) {
      const typeDef = this.typeStack.pop()!;
      this.typeDefinitions.set(this.currentTypeName, typeDef);
    }
    this.currentTypeName = undefined;
  }

  /**
   * `enterPrimitiveType` is called when entering a primitive type.
   */
  enterPrimitiveType(ctx: PrimitiveTypeContext) {
    const primitiveType = ctx.text as PrimitiveType;
    this.typeStack.push({ kind: 'primitive', primitiveType });
  }

  /**
   * `enterYorkieType` is called when entering a Yorkie type.
   */
  enterYorkieType(ctx: YorkieTypeContext) {
    // When tree schema body is present, ctx.text includes the full
    // `yorkie.Tree<{...}>` text. Extract just the base type name.
    let typeText = ctx.text;
    const angleBracketIndex = typeText.indexOf('<');
    if (angleBracketIndex !== -1) {
      typeText = typeText.substring(0, angleBracketIndex);
    }
    const yorkieType = typeText as YorkieType;

    if (ctx.treeSchemaBody()) {
      this.treeNodes = [];
    }

    // Mark that a tree schema body was explicitly provided (even if empty),
    // so `yorkie.Tree<{}>` is distinguishable from plain `yorkie.Tree`.
    this.typeStack.push({
      kind: 'yorkie',
      yorkieType,
      treeNodes: ctx.treeSchemaBody() ? [] : undefined,
    });
  }

  /**
   * `exitYorkieType` is called when exiting a Yorkie type.
   * Captures collected treeNodes onto the type definition.
   */
  exitYorkieType() {
    if (this.typeStack.length > 0) {
      const top = this.typeStack[this.typeStack.length - 1];
      if (
        top.kind === 'yorkie' &&
        top.yorkieType === 'yorkie.Tree' &&
        top.treeNodes !== undefined
      ) {
        top.treeNodes = [...this.treeNodes];
      }
      this.treeNodes = [];
    }
  }

  /**
   * `enterTreeNodeDef` is called when entering a tree node definition.
   */
  enterTreeNodeDef(ctx: TreeNodeDefContext) {
    const nodeType = ctx.Identifier().text;
    if (this.treeNodes.some((node) => node.nodeType === nodeType)) {
      throw new Error(`Duplicate tree node definition: "${nodeType}"`);
    }
    this.currentTreeNodeProps = { nodeType };
  }

  /**
   * `exitTreeNodeDef` is called when exiting a tree node definition.
   */
  exitTreeNodeDef() {
    this.treeNodes.push(this.currentTreeNodeProps!);
    this.currentTreeNodeProps = undefined;
  }

  /**
   * `enterTreeNodeProp` is called when entering a tree node property.
   */
  enterTreeNodeProp(ctx: TreeNodePropContext) {
    const key = ctx.Identifier().text;
    const value = ctx.StringLiteral().text.slice(1, -1); // Remove quotes
    if (key === 'content') this.currentTreeNodeProps!.content = value;
    else if (key === 'marks') this.currentTreeNodeProps!.marks = value;
    else if (key === 'group') this.currentTreeNodeProps!.group = value;
    else {
      throw new Error(`Unsupported tree node property: "${key}"`);
    }
  }

  /**
   * `enterTypeReference` is called when entering a type reference.
   */
  enterTypeReference(ctx: TypeReferenceContext) {
    const typeName = ctx.Identifier().text;
    this.typeStack.push({ kind: 'reference', typeName });
  }

  /**
   * `enterObjectType` is called when entering an object type.
   */
  enterObjectType() {
    this.propertyStack.push(this.currentProperties);
    this.currentProperties = [];
  }

  /**
   * `exitObjectType` is called when exiting an object type.
   */
  exitObjectType() {
    const properties = this.currentProperties;
    this.currentProperties = this.propertyStack.pop() || [];
    this.typeStack.push({ kind: 'object', properties });
  }

  /**
   * `enterPropertySignature` is called when entering a property signature.
   */
  enterPropertySignature(ctx: PropertySignatureContext) {
    const propName = ctx.propertyName().text;
    const isOptional = !!ctx.QUESTION();

    this.currentProperty = {
      name: propName,
      type: { kind: 'primitive', primitiveType: 'string' }, // temporary
      optional: isOptional,
    };
  }

  /**
   * `exitPropertySignature` is called when exiting a property signature.
   */
  exitPropertySignature() {
    if (this.currentProperty && this.typeStack.length > 0) {
      this.currentProperty.type = this.typeStack.pop()!;
      this.currentProperties.push(this.currentProperty);
    }
    this.currentProperty = undefined;
  }

  /**
   * `enterUnionType` is called when entering a union type.
   */
  enterUnionType() {
    this.unionContext = { values: [] };
  }

  /**
   * `exitUnionType` is called when exiting a union type.
   */
  exitUnionType() {
    if (this.unionContext && this.unionContext.values.length > 0) {
      this.typeStack.push({ kind: 'union', values: this.unionContext.values });
    }
    this.unionContext = undefined;
  }

  /**
   * `enterLiteral` is called when entering a literal.
   */
  enterLiteral(ctx: LiteralContext) {
    const text = ctx.text;
    let value: string | number | boolean | undefined = undefined;

    if (text.startsWith('"') && text.endsWith('"')) {
      value = text.slice(1, -1);
    } else if (!isNaN(Number(text))) {
      value = Number(text);
    } else if (text === 'true' || text === 'false') {
      value = text === 'true';
    } else {
      return; // Invalid literal
    }

    if (this.unionContext) {
      this.unionContext.values.push(value);
    } else {
      this.typeStack.push({ kind: 'union', values: [value] });
    }
  }

  /**
   * `build` returns the built ruleset.
   */
  build(): Array<Rule> {
    const documentType = this.typeDefinitions.get('Document');
    if (!documentType) {
      return [];
    }

    const rules: Array<Rule> = [];
    const visited = new Set<string>();

    this.expandType(documentType, '$', rules, 'Document', visited);

    return rules;
  }

  private expandType(
    typeDef: TypeDefinition,
    path: string,
    rules: Array<Rule>,
    currentTypeName?: string,
    visited: Set<string> = new Set(),
  ): void {
    const visitKey = `${path},${currentTypeName}`;

    if (visited.has(visitKey)) {
      return;
    }

    visited.add(visitKey);

    switch (typeDef.kind) {
      case 'primitive':
        rules.push({
          path,
          type: typeDef.primitiveType,
        });
        break;

      case 'yorkie': {
        const rule: YorkieTypeRule = { path, type: typeDef.yorkieType };
        if (
          typeDef.yorkieType === 'yorkie.Tree' &&
          typeDef.treeNodes !== undefined
        ) {
          rule.treeNodes = [...typeDef.treeNodes];
        }
        rules.push(rule);
        break;
      }

      case 'array': {
        const arrayRule: ArrayRule = {
          path,
          type: 'array',
        };

        // add items attribute
        if (typeDef.itemType.kind === 'reference') {
          const referencedType = this.typeDefinitions.get(
            typeDef.itemType.typeName,
          );
          if (referencedType && referencedType.kind === 'object') {
            arrayRule.items = {
              type: 'object',
              properties: referencedType.properties.map((p) => p.name),
            };
          }
        } else if (typeDef.itemType.kind === 'object') {
          arrayRule.items = {
            type: 'object',
            properties: typeDef.itemType.properties.map((p) => p.name),
          };
        }

        rules.push(arrayRule);

        const elementPath = `${path}[*]`;

        if (typeDef.itemType.kind === 'reference') {
          if (
            currentTypeName === typeDef.itemType.typeName &&
            path.includes('[*]')
          ) {
            return;
          }

          const referencedType = this.typeDefinitions.get(
            typeDef.itemType.typeName,
          );
          if (referencedType && referencedType.kind === 'object') {
            for (const property of referencedType.properties) {
              const propertyPath = `${elementPath}.${property.name}`;
              this.expandType(
                property.type,
                propertyPath,
                rules,
                typeDef.itemType.typeName,
                visited,
              );
            }
          }
        } else if (typeDef.itemType.kind === 'object') {
          for (const property of typeDef.itemType.properties) {
            const propertyPath = `${elementPath}.${property.name}`;
            this.expandType(
              property.type,
              propertyPath,
              rules,
              currentTypeName,
              visited,
            );
          }
        } else {
          this.expandType(
            typeDef.itemType,
            elementPath,
            rules,
            currentTypeName,
            visited,
          );
        }
        break;
      }

      case 'union':
        rules.push({
          path,
          type: 'enum',
          values: typeDef.values,
        });
        break;

      case 'object': {
        const objectRule: ObjectRule = {
          path,
          type: 'object',
          properties: typeDef.properties.map((p) => p.name),
        };

        const optionalProps = typeDef.properties
          .filter((p) => p.optional)
          .map((p) => p.name);
        if (optionalProps.length > 0) {
          objectRule.optional = optionalProps;
        }

        rules.push(objectRule);

        // Recursively expand properties
        for (const property of typeDef.properties) {
          const propertyPath = `${path}.${property.name}`;
          this.expandType(
            property.type,
            propertyPath,
            rules,
            currentTypeName,
            visited,
          );
        }
        break;
      }

      case 'reference': {
        const referencedType = this.typeDefinitions.get(typeDef.typeName);
        if (!referencedType) {
          return;
        }

        if (currentTypeName === typeDef.typeName) {
          if (path.includes('[*]')) {
            // e.g. Node[] type in Node
            if (referencedType.kind === 'object') {
              const objectRule: ObjectRule = {
                path,
                type: 'object',
                properties: referencedType.properties.map((p) => p.name),
              };
              rules.push(objectRule);
            }
            return;
          }

          if (referencedType.kind === 'object') {
            // e.g. Node type in Node
            const objectRule: ObjectRule = {
              path,
              type: 'object',
              properties: referencedType.properties.map((p) => p.name),
            };
            rules.push(objectRule);

            for (const property of referencedType.properties) {
              const propertyPath = `${path}[*].${property.name}`;
              this.expandType(
                property.type,
                propertyPath,
                rules,
                typeDef.typeName,
                visited,
              );
            }
          }
          return;
        }

        this.expandType(referencedType, path, rules, typeDef.typeName, visited);
        break;
      }
    }
  }
}

/**
 * `buildRuleset` builds a ruleset from the given schema string.
 */
export function buildRuleset(schema: string): Array<Rule> {
  const stream = CharStreams.fromString(schema);
  const lexer = new YorkieSchemaLexer(stream);
  const tokens = new CommonTokenStream(lexer);
  const parser = new YorkieSchemaParser(tokens);
  const tree = parser.document();
  const builder = new RulesetBuilder();
  ParseTreeWalker.DEFAULT.walk<YorkieSchemaListener>(builder, tree);
  return builder.build();
}
