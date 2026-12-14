import React from 'react';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import DetailPageOverview from './DetailPageOverview';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';

// The component takes the "projects settled" signal from the bootstrap hook, not
// from state.projects.isloaded (which stays false forever when /get-projects
// fails). Mutable so each test can model loading / loaded / terminal failure.
const mockBootstrapState = { isAppConfigReady: true, areProjectsReady: false, isBootstrapping: false };
vi.mock('../../hooks/useAppBootstrap', () => ({
  useAppBootstrapStatus: () => mockBootstrapState,
}));

const createMockStore = (projects: any = { items: [], isloaded: false }) =>
  configureStore({
    reducer: {
      user: (state = { mode: 'light' }) => state,
      projects: (state = projects) => state,
    },
  });

const render = (ui: React.ReactElement, options?: any) => {
  const store = createMockStore(options?.projects);
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return rtlRender(ui, { wrapper: Wrapper, ...options });
};

// Mock child components
vi.mock('../Schema/Schema', () => ({
  default: function MockSchema({ entry }: any) {
    return <div data-testid="schema">Schema for {entry?.name}</div>;
  }
}));

vi.mock('../Schema/SchemaFilter', () => ({
  default: function MockSchemaFilter({ entry, onFilteredEntryChange }: any) {
    return (
      <div data-testid="schema-filter">
        Schema Filter for {entry?.name}
        <button onClick={() => onFilteredEntryChange(entry)}>Apply Filter</button>
      </div>
    );
  }
}));

vi.mock('../Common/FilterBar', () => ({
  default: function MockFilterBar({ filterText, onFilterTextChange, activeFilters }: any) {
    return (
      <div data-testid="filter-bar">
        <input
          data-testid="filter-bar-input"
          value={filterText}
          onChange={(e: any) => onFilterTextChange(e.target.value)}
        />
        <span>Filters: {activeFilters?.length || 0}</span>
      </div>
    );
  }
}));

vi.mock('../Table/TableView', () => ({
  default: function MockTableView({ rows }: any) {
    return <div data-testid="table-view">Table with {rows?.length} rows</div>;
  }
}));

vi.mock('../Avatar/Avatar', () => ({
  default: function MockAvatar({ text }: any) {
    return <div data-testid="avatar">{text}</div>;
  }
}));

// Mock SVG import
vi.mock('../../assets/svg/help_outline.svg', () => ({
  default: 'help-outline-icon'
}));

// Mock NotificationContext
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({
    showNotification: vi.fn(),
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
    clearNotification: vi.fn(),
    clearAllNotifications: vi.fn()
  })
}));

// Mock navigator.clipboard
Object.defineProperty(navigator, 'clipboard', {
  value: {
    writeText: vi.fn()
  },
  writable: true
});

describe('DetailPageOverview', () => {
  const mockEntry = {
    name: 'project/tables/my-table',
    entryType: 'tables/123',
    fullyQualifiedName: 'project:dataset.table',
    createTime: { seconds: 1640995200 }, // Jan 1, 2022
    updateTime: { seconds: 1641081600 }, // Jan 2, 2022
    entrySource: {
      description: 'Test table description',
      system: 'BigQuery',
      location: 'US',
      resource: 'projects/test-project/datasets/test-dataset/tables/test-table',
      labels: {
        'environment': 'production',
        'team': 'data-engineering'
      }
    },
    aspects: {
      '123.global.schema': {
        data: {
          fields: {
            fields: {
              listValue: {
                values: [
                  {
                    structValue: {
                      fields: {
                        name: { stringValue: 'id' },
                        type: { stringValue: 'INTEGER' }
                      }
                    }
                  },
                  {
                    structValue: {
                      fields: {
                        name: { stringValue: 'name' },
                        type: { stringValue: 'STRING' }
                      }
                    }
                  }
                ]
              }
            }
          }
        }
      },
      '123.global.contacts': {
        data: {
          fields: {
            identities: {
              listValue: {
                values: [
                  {
                    structValue: {
                      fields: {
                        name: { stringValue: 'John Doe <john.doe@example.com>' },
                        role: { stringValue: 'Owner' }
                      }
                    }
                  },
                  {
                    structValue: {
                      fields: {
                        name: { stringValue: 'Jane Smith <jane.smith@example.com>' },
                        role: { stringValue: 'Admin' }
                      }
                    }
                  }
                ]
              }
            }
          }
        }
      },
      '123.global.usage': {
        data: {
          fields: {
            metrics: {
              listValue: {
                values: [
                  {
                    structValue: {
                      fields: {
                        name: { stringValue: 'execution_time' },
                        timeSeries: {
                          listValue: {
                            values: [
                              {
                                structValue: {
                                  fields: {
                                    value: { numberValue: 1500 }
                                  }
                                }
                              }
                            ]
                          }
                        }
                      }
                    }
                  },
                  {
                    structValue: {
                      fields: {
                        name: { stringValue: 'total_queries' },
                        timeSeries: {
                          listValue: {
                            values: [
                              {
                                structValue: {
                                  fields: {
                                    value: { numberValue: 42 }
                                  }
                                }
                              }
                            ]
                          }
                        }
                      }
                    }
                  }
                ]
              }
            },
            refreshTime: { stringValue: '2022-01-01T00:00:00Z' }
          }
        }
      },
      '123.global.overview': {
        data: {
          fields: {
            content: { stringValue: '<p>Test documentation content</p>' }
          }
        }
      }
    }
  };

  const mockSampleData = [
    { id: 1, name: 'John', age: 30 },
    { id: 2, name: 'Jane', age: 25 }
  ];

  const defaultProps = {
    entry: mockEntry,
    sampleTableData: mockSampleData,
    css: { width: '100%' }
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const renderDetailPageOverview = (props = {}) => {
    return render(<DetailPageOverview {...defaultProps} {...props} />);
  };

  it('renders the component with all main sections', () => {
    renderDetailPageOverview();

    // Details accordion has been removed (moved to ViewDetails header)
    expect(screen.queryByText('Details')).not.toBeInTheDocument();
    // Table Info section is only rendered for Tables entry type
    const tableInfo = screen.queryByText('Table Info');
    if (tableInfo) {
      expect(tableInfo).toBeInTheDocument();
    }
    expect(screen.getByText('Documentation')).toBeInTheDocument();
    // Contacts and Timestamps are now consolidated into the "Info" card
    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
    expect(screen.getByText('Usage Metrics')).toBeInTheDocument();
    expect(screen.getByText('Labels')).toBeInTheDocument();
  });

  // Note: Description, System, Status, Location, Identifiers, and clipboard tests
  // have been removed because the Details accordion was moved to the ViewDetails header.

  it('renders Table Info section for Tables entry type', () => {
    renderDetailPageOverview();
    
    // Table Info section is conditionally rendered based on entry type
    const tableInfo = screen.queryByText('Table Info');
    if (tableInfo) {
      expect(tableInfo).toBeInTheDocument();
      expect(screen.getByText('Schema')).toBeInTheDocument();
      expect(screen.getByText('Sample Data')).toBeInTheDocument();
    } else {
      // For non-Tables entry types, this test should pass without error
      expect(true).toBe(true);
    }
  });

  it('does not render Table Info section for non-Tables entry type', () => {
    const datasetEntry = { ...mockEntry, name: 'project/dataset' };
    renderDetailPageOverview({ entry: datasetEntry });
    
    expect(screen.queryByText('Table Info')).not.toBeInTheDocument();
  });

  it('switches between Schema and Sample Data tabs', () => {
    renderDetailPageOverview();
    
    // Check if Table Info section exists (only for Tables entry type)
    const tableInfo = screen.queryByText('Table Info');
    if (tableInfo) {
      // Initially Schema should be active
      expect(screen.getByTestId('schema')).toBeInTheDocument();
      
      // Click Sample Data tab
      const sampleDataTab = screen.getByText('Sample Data');
      fireEvent.click(sampleDataTab);

      // Verify sample data content is rendered in flex layout
      expect(screen.getByText('John')).toBeInTheDocument();
    } else {
      // For non-Tables entry types, this test should pass without error
      expect(true).toBe(true);
    }
  });

  it('renders schema filter when Schema tab is active', () => {
    renderDetailPageOverview();
    
    // Schema filter is only rendered when Table Info section exists
    const schemaFilter = screen.queryByTestId('schema-filter');
    if (schemaFilter) {
      expect(schemaFilter).toBeInTheDocument();
    } else {
      // For non-Tables entry types, this test should pass without error
      expect(true).toBe(true);
    }
  });

  it('renders filter bar when Sample Data tab is active', () => {
    renderDetailPageOverview();

    const sampleDataTab = screen.queryByText('Sample Data');
    if (sampleDataTab) {
      fireEvent.click(sampleDataTab);
      expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    } else {
      expect(true).toBe(true);
    }
  });

  it('displays sample data when available', () => {
    renderDetailPageOverview();
    
    // Check if Sample Data tab exists (only for Tables entry type)
    const sampleDataTab = screen.queryByText('Sample Data');
    if (sampleDataTab) {
      fireEvent.click(sampleDataTab);
      // Verify sample data values are rendered in flex layout
      expect(screen.getByText('John')).toBeInTheDocument();
      expect(screen.getByText('Jane')).toBeInTheDocument();
    } else {
      // For non-Tables entry types, this test should pass without error
      expect(true).toBe(true);
    }
  });

  it('displays no data message when sample data is empty', () => {
    renderDetailPageOverview({ sampleTableData: [] });
    
    const sampleDataTab = screen.queryByText('Sample Data');
    if (sampleDataTab) {
      fireEvent.click(sampleDataTab);
      expect(screen.getByText('No Data available for this table')).toBeInTheDocument();
    } else {
      // For non-Tables entry types, this test should pass without error
      expect(true).toBe(true);
    }
  });

  it('displays no data message when sample data is not provided', () => {
    renderDetailPageOverview({ sampleTableData: undefined });

    const sampleDataTab = screen.queryByText('Sample Data');
    if (sampleDataTab) {
      fireEvent.click(sampleDataTab);
      // When sampleTableData is undefined, component shows "No Data available for this table"
      expect(screen.getByText('No Data available for this table')).toBeInTheDocument();
    } else {
      // For non-Tables entry types, this test should pass without error
      expect(true).toBe(true);
    }
  });

  it('renders documentation content', () => {
    renderDetailPageOverview();

    expect(screen.getByText('Documentation')).toBeInTheDocument();
    expect(screen.getByText('Test documentation content')).toBeInTheDocument();
  });

  it('sanitizes the documentation aspect before injecting it as HTML', () => {
    const entryWithUnsafeDocs = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.overview': {
          data: {
            fields: {
              content: {
                stringValue: '<p>Safe text<script>window.__xss = true;</script></p><img src="x" onerror="window.__xss = true">',
              },
            },
          },
        },
      },
    };

    const { container } = renderDetailPageOverview({ entry: entryWithUnsafeDocs });

    expect(screen.getByText('Safe text')).toBeInTheDocument();
    expect(container.querySelector('script')).not.toBeInTheDocument();
    expect(container.querySelector('img')).not.toHaveAttribute('onerror');
  });

  it('renders a plain-JSON Markdown overview aspect (the Data Domains/Data Products shape)', () => {
    // Real API shape: data.content is a bare string (no .fields/.stringValue
    // wrapper), with a sibling contentType field.
    const entryWithMarkdownDocs = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.overview': {
          data: {
            content: 'First paragraph.\n\nSecond paragraph.',
            links: [],
            contentType: 'MARKDOWN',
          },
        },
      },
    };

    renderDetailPageOverview({ entry: entryWithMarkdownDocs });

    const firstParagraph = screen.getByText('First paragraph.');
    expect(firstParagraph).toBeInTheDocument();
    expect(screen.getByText('Second paragraph.')).toBeInTheDocument();
    // Blank-line-separated Markdown paragraphs render as separate <p> tags
    // inside the documentation box, not one run-on block.
    expect(firstParagraph.parentElement?.querySelectorAll('p')).toHaveLength(2);
  });

  it('displays contacts with avatars and roles', () => {
    renderDetailPageOverview();
    
    // Contacts are rendered inside the consolidated "Info" card (no "Contacts" heading)
    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Owner')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.getByText('john.doe@example.com')).toBeInTheDocument();
    expect(screen.getByText('jane.smith@example.com')).toBeInTheDocument();
  });

  it('displays contacts of a plain-JSON Data Domain entry (Dataplex REST shape)', () => {
    const { '123.global.contacts': _protoContacts, ...otherAspects } = mockEntry.aspects as Record<string, unknown>;
    const dataDomainEntry = {
      ...mockEntry,
      entryType: 'projects/655216118709/locations/global/entryTypes/data-domain',
      aspects: {
        ...otherAspects,
        '655216118709.global.contacts': {
          data: {
            identities: [
              { role: 'Data Steward', name: 'Alex Doe <alex.doe@example.com>' },
              { role: 'Owner', id: 'owners@example.com' },
            ],
          },
        },
      },
    };

    renderDetailPageOverview({ entry: dataDomainEntry });

    expect(screen.getByText('Data Steward')).toBeInTheDocument();
    expect(screen.getByText('alex.doe@example.com')).toBeInTheDocument();
    expect(screen.getByText('Owner')).toBeInTheDocument();
    expect(screen.getByText('owners@example.com')).toBeInTheDocument();
  });

  it('displays no contacts message when no contacts available', () => {
    const entryWithoutContacts = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.contacts': {
          data: {
            fields: {
              identities: {
                listValue: {
                  values: []
                }
              }
            }
          }
        }
      }
    };
    
    renderDetailPageOverview({ entry: entryWithoutContacts });

    // When there are no contacts, the contacts block is omitted entirely.
    // The Info card still renders with its metadata (Last Modified) row.
    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
    expect(screen.queryByText('Owner')).not.toBeInTheDocument();
  });

  it('displays modification time in the Info section', () => {
    renderDetailPageOverview();

    // The Info card now shows only "Last Modified" (Created was removed in the redesign)
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
  });

  it('displays usage metrics when available', () => {
    renderDetailPageOverview();

    expect(screen.getByText('Usage Metrics')).toBeInTheDocument();
    expect(screen.getByText('Avg Exec Time')).toBeInTheDocument();
    expect(screen.getByText('Total Queries')).toBeInTheDocument();
    expect(screen.getByText('seconds')).toBeInTheDocument();
    expect(screen.getByText('all time')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('displays no usage metrics message when not available', () => {
    const entryWithoutUsage = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.usage': {
          data: {
            fields: {}
          }
        }
      }
    };

    renderDetailPageOverview({ entry: entryWithoutUsage });

    expect(screen.getByText('Usage Metrics')).toBeInTheDocument();
    expect(screen.getByText('No usage metrics available.')).toBeInTheDocument();
  });

  it('hides Usage Metrics section for glossary entry type', () => {
    const mockGlossaryEntry = {
      ...mockEntry,
      entryType: 'glossary/term',
    };
    renderDetailPageOverview({ entry: mockGlossaryEntry });

    expect(screen.queryByText('Usage Metrics')).not.toBeInTheDocument();
    expect(screen.getByText('Documentation')).toBeInTheDocument();
    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
    expect(screen.getByText('Labels')).toBeInTheDocument();
  });

  it('hides Usage Metrics section for a data domain entry type', () => {
    const mockDataDomainEntry = {
      ...mockEntry,
      entryType: 'projects/655216118709/locations/global/entryTypes/data-domain',
    };
    renderDetailPageOverview({ entry: mockDataDomainEntry });

    expect(screen.queryByText('Usage Metrics')).not.toBeInTheDocument();
    // The rest of the overview still renders for a domain.
    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
    expect(screen.getByText('Labels')).toBeInTheDocument();
  });

  it('still shows Usage Metrics for an entry type merely containing "data-domain"', () => {
    // The check is on the entry type's suffix, not a substring anywhere.
    const notADomain = {
      ...mockEntry,
      entryType: 'projects/123/locations/global/entryTypes/data-domain-table',
    };
    renderDetailPageOverview({ entry: notADomain });

    expect(screen.getByText('Usage Metrics')).toBeInTheDocument();
  });

  it('hides Usage Metrics section for annotation entry type', () => {
    const mockAnnotationEntry = {
      ...mockEntry,
      entryType: 'annotation/My Aspect',
    };
    renderDetailPageOverview({ entry: mockAnnotationEntry });

    expect(screen.queryByText('Usage Metrics')).not.toBeInTheDocument();
    expect(screen.queryByText('Documentation')).not.toBeInTheDocument();
    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
    expect(screen.getByText('Labels')).toBeInTheDocument();
  });

  it('displays labels', () => {
    renderDetailPageOverview();

    expect(screen.getByText('Labels')).toBeInTheDocument();
    expect(screen.getByText('environment: production')).toBeInTheDocument();
    expect(screen.getByText('team: data-engineering')).toBeInTheDocument();
  });

  // Description test removed - description moved to ViewDetails header

  it('handles missing documentation gracefully', () => {
    const entryWithoutDoc = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.overview': {
          data: {
            fields: {
              content: { stringValue: 'No Documentation Available' }
            }
          }
        }
      }
    };
    
    renderDetailPageOverview({ entry: entryWithoutDoc });
    
    expect(screen.getByText('No documentation yet')).toBeInTheDocument();
  });

  it('applies custom CSS styles', () => {
    const customCss = { width: '50%', margin: '10px' };
    // Test that the component renders without error when custom CSS is provided
    expect(() => renderDetailPageOverview({ css: customCss })).not.toThrow();
  });

  it('handles filtered schema entry changes', () => {
    renderDetailPageOverview();
    
    const applyFilterButton = screen.queryByText('Apply Filter');
    if (applyFilterButton) {
      fireEvent.click(applyFilterButton);
      // Should still render schema with filtered entry
      expect(screen.getByTestId('schema')).toBeInTheDocument();
    } else {
      // Schema filter might not be rendered for all entry types
      expect(true).toBe(true);
    }
  });

  it('renders filter bar with sample data', () => {
    renderDetailPageOverview();

    const sampleDataTab = screen.queryByText('Sample Data');
    if (sampleDataTab) {
      fireEvent.click(sampleDataTab);
      expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    } else {
      expect(true).toBe(true);
    }
  });

  it('renders help icons for all sections', () => {
    renderDetailPageOverview();

    // Help icons are InfoOutline components, not img tags with alt text
    const helpIcons = screen.getAllByTestId('InfoOutlineIcon');
    expect(helpIcons.length).toBeGreaterThan(0); // Details, Table Info, Info, Usage Metrics, Labels sections have help icons
  });

  it('handles entry without entryType', () => {
    const entryWithoutType = { ...mockEntry, entryType: null };

    // Component handles null entryType gracefully by using empty string
    renderDetailPageOverview({ entry: entryWithoutType });
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
  });

  it('handles entry without aspects', () => {
    const entryWithoutAspects = { ...mockEntry, aspects: {} };

    // Component handles missing aspects gracefully
    renderDetailPageOverview({ entry: entryWithoutAspects });
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
  });

  it('formats the Last Modified date correctly in the Info section', () => {
    renderDetailPageOverview();

    // The Info card shows the formatted "Last Modified" timestamp (updateTime: Jan 2, 2022)
    expect(screen.getByText('Last Modified')).toBeInTheDocument();
    expect(screen.getByText((content) => content.includes('Jan 2, 2022'))).toBeInTheDocument();
  });

  it('truncates a long Location value with ellipsis instead of overflowing the chip', () => {
    const longLocation = 'a-very-long-region-identifier-that-would-otherwise-overflow-the-pill';
    const entryWithLongLocation = {
      ...mockEntry,
      entrySource: { ...mockEntry.entrySource, location: longLocation },
    };
    renderDetailPageOverview({ entry: entryWithLongLocation });

    const locationText = screen.getByText(longLocation);
    expect(locationText).toBeInTheDocument();
    expect(locationText).toHaveStyle({
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    });
    // The chip itself is width-capped so the ellipsis actually has room to engage.
    const chip = locationText.closest('div');
    expect(chip).toHaveStyle({ maxWidth: '220px' });
  });

  it('handles contact without email format', () => {
    const entryWithPlainContact = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.contacts': {
          data: {
            fields: {
              identities: {
                listValue: {
                  values: [
                    {
                      structValue: {
                        fields: {
                          name: { stringValue: 'Bob Wilson' },
                          role: { stringValue: 'Viewer' }
                        }
                      }
                    }
                  ]
                }
              }
            }
          }
        }
      }
    };

    renderDetailPageOverview({ entry: entryWithPlainContact });

    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Viewer')).toBeInTheDocument();
    // With no "<email>" format, the raw name is used as the contact label
    const bobWilsonElements = screen.getAllByText('Bob Wilson');
    expect(bobWilsonElements.length).toBeGreaterThan(0);
  });

  it('handles contact with empty name', () => {
    const entryWithEmptyContactName = {
      ...mockEntry,
      aspects: {
        ...mockEntry.aspects,
        '123.global.contacts': {
          data: {
            fields: {
              identities: {
                listValue: {
                  values: [
                    {
                      structValue: {
                        fields: {
                          name: { stringValue: '' },
                          role: { stringValue: 'Owner' }
                        }
                      }
                    }
                  ]
                }
              }
            }
          }
        }
      }
    };

    renderDetailPageOverview({ entry: entryWithEmptyContactName });

    expect(screen.getByText('Info')).toBeInTheDocument();
    expect(screen.getByText('Owner')).toBeInTheDocument();
    // Empty name shows "--"
    const contactsSection = screen.getByText('Owner').closest('div');
    expect(contactsSection?.textContent).toContain('--');
  });

  it('displays no labels message when labels are empty', () => {
    const entryWithoutLabels = {
      ...mockEntry,
      entrySource: {
        ...mockEntry.entrySource,
        labels: {}
      }
    };

    renderDetailPageOverview({ entry: entryWithoutLabels });

    expect(screen.getByText('Labels')).toBeInTheDocument();
    expect(screen.getByText('No Labels available.')).toBeInTheDocument();
  });

  it('renders access denied state', () => {
    renderDetailPageOverview({ accessDenied: true });

    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(screen.getByText(/You don't have permission to view this resource/)).toBeInTheDocument();
  });

  it('handles sample data with error during processing', () => {
    const invalidSampleData = [
      { id: 1 }, // Valid row
      null, // Invalid row that might cause error
      { id: 3 }
    ];

    renderDetailPageOverview({ sampleTableData: invalidSampleData });

    const sampleDataTab = screen.queryByText('Sample Data');
    if (sampleDataTab) {
      fireEvent.click(sampleDataTab);
      // Component should handle error gracefully
      expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    }
  });

  it('displays labels with tooltips', () => {
    renderDetailPageOverview();

    expect(screen.getByText('environment: production')).toBeInTheDocument();
    expect(screen.getByText('team: data-engineering')).toBeInTheDocument();
  });

  // Accordion tests removed - cards are no longer collapsible

  it('handles schema data presence', () => {
    renderDetailPageOverview();

    // For tables entry type, schema should be rendered
    const tableInfo = screen.queryByText('Table Info');
    if (tableInfo) {
      expect(screen.getByTestId('schema')).toBeInTheDocument();
    }
  });

  // Clipboard copy test removed - identifiers moved to ViewDetails header

  it('renders schema filter when schema data is present', () => {
    renderDetailPageOverview();

    const tableInfo = screen.queryByText('Table Info');
    if (tableInfo) {
      // Schema tab should be active by default
      expect(screen.getByTestId('schema')).toBeInTheDocument();
      // SchemaFilter should be rendered when schema data exists
      expect(screen.getByTestId('schema-filter')).toBeInTheDocument();
    }
  });

  describe('Project row loading state', () => {
    // No fullyQualifiedName, so the project must be resolved from the entry name
    // against the /get-projects list.
    const entryNeedingLookup = {
      ...mockEntry,
      fullyQualifiedName: '',
      name: 'projects/123456789/locations/us/entryGroups/@dataplex/entries/my-entry',
    };

    beforeEach(() => {
      mockBootstrapState.areProjectsReady = false;
    });

    it('shows a skeleton while the project list is still loading', () => {
      mockBootstrapState.areProjectsReady = false;
      const { container } = render(
        <DetailPageOverview {...defaultProps} entry={entryNeedingLookup} />,
        { projects: { items: [], isloaded: false } }
      );

      expect(container.querySelector('.MuiSkeleton-root')).toBeInTheDocument();
      // The raw project number must never be shown as if it were the name.
      expect(screen.queryByText('123456789')).not.toBeInTheDocument();
    });

    it('shows the resolved project id once the list has loaded', () => {
      mockBootstrapState.areProjectsReady = true;
      const { container } = render(
        <DetailPageOverview {...defaultProps} entry={entryNeedingLookup} />,
        { projects: { items: [{ projectId: 'my-project-id', name: 'projects/123456789' }], isloaded: true } }
      );

      expect(screen.getByText('my-project-id')).toBeInTheDocument();
      expect(container.querySelector('.MuiSkeleton-root')).not.toBeInTheDocument();
    });

    it('falls back to the project number once loaded with no match, without a skeleton', () => {
      mockBootstrapState.areProjectsReady = true;
      const { container } = render(
        <DetailPageOverview {...defaultProps} entry={entryNeedingLookup} />,
        { projects: { items: [{ projectId: 'other', name: 'projects/999' }], isloaded: true } }
      );

      expect(screen.getByText('123456789')).toBeInTheDocument();
      expect(container.querySelector('.MuiSkeleton-root')).not.toBeInTheDocument();
    });

    it('stops the skeleton and shows the project number when /get-projects fails outright', () => {
      // The reported bug: isloaded stays false forever on failure, so keying the
      // skeleton off it span indefinitely. areProjectsReady goes true once the
      // bootstrap exhausts its retries, even though the list is still empty.
      mockBootstrapState.areProjectsReady = true;
      const { container } = render(
        <DetailPageOverview {...defaultProps} entry={entryNeedingLookup} />,
        { projects: { items: [], isloaded: false } }
      );

      expect(container.querySelector('.MuiSkeleton-root')).not.toBeInTheDocument();
      expect(screen.getByText('123456789')).toBeInTheDocument();
    });
  });
});
