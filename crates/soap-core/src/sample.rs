//! A ready-made sample project for first-time users: the public dneonline.com calculator,
//! with project variables, two environments (one overriding the project values) and a
//! secret variable, all already used in requests.

use std::collections::BTreeMap;

use crate::assertions::{Assertion, Check};
use crate::http::{Auth, HeaderEntry, RequestSpec};
use crate::project::{Environment, FORMAT_VERSION, Project, SavedRequest, Variable, WsdlEntry};
use crate::wsdl::{SoapVersion, parse_wsdl_with_imports};
use crate::Result;

const WSDL: &str = include_str!("sample/calculator.wsdl");
const WSDL_SOURCE: &str = "http://www.dneonline.com/calculator.asmx?WSDL";
const ENDPOINT: &str = "http://www.dneonline.com/calculator.asmx";
const INTERFACE: &str = "CalculatorSoap";

// Comments must not contain double braces: they would be substituted like any placeholder.
const GUIDE: &str = "<!--
  Welcome! This sample calls a free public test calculator.

  - Press Send (Ctrl+Enter, or Cmd+Enter on a Mac) to run this request.
  - The endpoint and the numbers below are variables. Hover one to see its value
    and where it comes from.
  - Switch the environment at the top of the sidebar and send again: the numbers change.
  - Open Variables & Environments (the button next to the environment picker) to see
    how project variables are overridden by an environment.
  - Type two opening braces anywhere to pick a variable from a list.
  - The Divide request shows a secret variable, kept in your OS keychain.
-->
";

const SECRET_NOTE: &str = "<!--
  This request sends an X-Api-Key header (see the Headers tab) whose value is the
  secret variable apiKey. Secret values are stored in your OS keychain, never in the
  project file, and are masked in the sent request.

  apiKey has no value yet: open Variables & Environments and type any value next to it
  (the calculator ignores the header, so use a made-up one, not a real key).
-->
";

fn var(name: &str, value: &str) -> Variable {
    Variable { name: name.into(), value: value.into(), secret: false }
}

fn body(op: &str, note: &str) -> String {
    format!(
        r#"{note}<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="http://tempuri.org/">
   <soapenv:Header/>
   <soapenv:Body>
      <tns:{op}>
         <tns:intA>{{{{a}}}}</tns:intA>
         <tns:intB>{{{{b}}}}</tns:intB>
      </tns:{op}>
   </soapenv:Body>
</soapenv:Envelope>"#
    )
}

fn request(op: &str, name: &str, note: &str) -> SavedRequest {
    SavedRequest {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.into(),
        wsdl_id: String::new(),
        interface_name: INTERFACE.into(),
        operation_name: op.into(),
        spec: RequestSpec {
            endpoint: "{{calculatorUrl}}".into(),
            soap_version: SoapVersion::Soap11,
            soap_action: Some(format!("http://tempuri.org/{op}")),
            body: body(op, note),
            headers: vec![],
            auth: Auth::None,
            timeout_secs: 30,
            accept_invalid_certs: false,
        },
        assertions: vec![],
    }
}

/// The sample project, parsed and ready to use. Each call gets fresh ids, so secrets set
/// in one copy of the sample never leak into another.
pub fn sample_project() -> Result<Project> {
    let new_id = || uuid::Uuid::new_v4().to_string();
    let wsdl_id = new_id();

    let mut add = request("Add", "Start here", GUIDE);
    add.assertions = vec![
        Assertion { id: new_id(), enabled: true, check: Check::StatusCode { code: 200 } },
        Assertion { id: new_id(), enabled: true, check: Check::NoSoapFault },
    ];
    let mut divide = request("Divide", "With a secret header", SECRET_NOTE);
    divide.spec.headers =
        vec![HeaderEntry { name: "X-Api-Key".into(), value: "{{apiKey}}".into(), enabled: true }];
    let mut requests = vec![add, request("Subtract", "Request 1", ""), request("Multiply", "Request 1", ""), divide];
    for r in &mut requests {
        r.wsdl_id = wsdl_id.clone();
    }

    let small = Environment { id: new_id(), name: "Small numbers".into(), variables: vec![var("a", "2")] };
    let large =
        Environment { id: new_id(), name: "Large numbers".into(), variables: vec![var("a", "1200"), var("b", "34")] };

    Ok(Project {
        version: FORMAT_VERSION,
        id: new_id(),
        name: "Calculator (sample)".into(),
        variables: vec![
            var("calculatorUrl", ENDPOINT),
            var("a", "10"),
            var("b", "5"),
            Variable { name: "apiKey".into(), value: String::new(), secret: true },
        ],
        active_environment: Some(small.id.clone()),
        environments: vec![small, large],
        wsdls: vec![WsdlEntry {
            id: wsdl_id,
            source: WSDL_SOURCE.into(),
            text: WSDL.into(),
            imports: vec![],
            interface_labels: BTreeMap::new(),
            document: Some(parse_wsdl_with_imports(WSDL, &[])?),
        }],
        requests,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vars::{VarValue, Vars, references, resolve_spec};
    use crate::validate::check_syntax;

    #[test]
    fn sample_is_consistent() {
        let p = sample_project().unwrap();
        let doc = p.wsdls[0].document.as_ref().unwrap();
        let iface = doc.interfaces.iter().find(|i| i.name == INTERFACE).unwrap();
        assert_eq!(iface.endpoints, [ENDPOINT]);
        for r in &p.requests {
            let op = iface.operations.iter().find(|o| o.name == r.operation_name).unwrap();
            assert_eq!(r.spec.soap_action, op.soap_action);
            assert!(check_syntax(&r.spec.body).is_none(), "{} body is not well-formed", r.operation_name);
        }
        // Every referenced variable is defined at project level, and only apiKey is secret.
        let used = references(&serde_json::to_string(&p.requests).unwrap());
        for name in &used {
            assert!(p.variables.iter().any(|v| &v.name == name), "{name} undefined");
        }
        assert_eq!(p.variables.iter().filter(|v| v.secret).map(|v| v.name.as_str()).collect::<Vec<_>>(), ["apiKey"]);
        assert!(p.environments.iter().any(|e| Some(&e.id) == p.active_environment.as_ref()));
    }

    #[test]
    fn sample_resolves_and_round_trips() {
        let p = sample_project().unwrap();
        let mut vars = Vars::new();
        for v in &p.variables {
            let value = if v.secret { "demo".to_string() } else { v.value.clone() };
            vars.insert(v.name.clone(), VarValue { value, secret: v.secret });
        }
        for r in &p.requests {
            let spec = resolve_spec(&r.spec, &vars).unwrap();
            assert_eq!(spec.endpoint, ENDPOINT);
            assert!(!spec.body.contains("{{"));
        }
        // Fresh ids each time.
        assert_ne!(p.id, sample_project().unwrap().id);
        // Survives the on-disk form.
        let json = serde_json::to_string(&crate::project::for_disk(&p)).unwrap();
        let mut back: Project = serde_json::from_str(&json).unwrap();
        crate::project::hydrate(&mut back).unwrap();
        assert_eq!(back.requests.len(), 4);
    }

    #[test]
    fn sample_requests_have_no_validation_findings() {
        let p = sample_project().unwrap();
        let w = &p.wsdls[0];
        let iface = w.document.as_ref().unwrap().interfaces.iter().find(|i| i.name == INTERFACE).unwrap();
        let names: Vec<String> = p.variables.iter().map(|v| v.name.clone()).collect();
        for r in &p.requests {
            let op = iface.operations.iter().find(|o| o.name == r.operation_name).unwrap();
            let target = crate::validate::Target {
                wsdl_text: &w.text,
                imports: &w.imports,
                binding_version: iface.soap_version,
                operation: op,
                soap_version: r.spec.soap_version,
                soap_action: r.spec.soap_action.as_deref(),
            };
            let issues = crate::validate::validate_request(&r.spec.body, Some(&target), &names);
            assert!(issues.is_empty(), "{}: {issues:?}", r.operation_name);
        }
    }

    #[tokio::test]
    #[ignore = "hits the live dneonline.com calculator"]
    async fn sample_add_works_live() {
        let p = sample_project().unwrap();
        let mut vars = Vars::new();
        for v in p.variables.iter().filter(|v| !v.secret) {
            vars.insert(v.name.clone(), VarValue { value: v.value.clone(), secret: false });
        }
        let add = &p.requests[0];
        let spec = resolve_spec(&add.spec, &vars).unwrap();
        let resp = crate::http::send(&spec, &[]).await.unwrap();
        assert_eq!(resp.status, 200, "{}", resp.body);
        assert!(resp.body.contains("<AddResult>15</AddResult>"), "{}", resp.body);
    }
}
